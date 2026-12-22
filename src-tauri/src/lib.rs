use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};
use tauri::{Emitter, Manager};

#[derive(Debug, Serialize, Deserialize)]
pub struct VideoInfo {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Serialize)]
struct ExportProgress {
    percent: f64,
    #[serde(rename = "outTimeSeconds")]
    out_time_seconds: f64,
    #[serde(rename = "totalSeconds")]
    total_seconds: f64,
}

fn default_rotation() -> f64 {
    0.0
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformExport {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub opacity: f64,
    #[serde(default = "default_rotation")]
    pub rotation: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformKeyframeExport {
    pub time: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub opacity: f64,
    pub rotation: f64,
    pub volume: f64,
    // Only meaningful for text clips: an override of the displayed content from
    // this keyframe's time onward (a step change, not interpolated — text can't
    // be blended). Absent on keyframes that don't change the text.
    #[serde(default)]
    pub text: Option<String>,
}

fn default_volume() -> f64 {
    1.0
}

fn default_speed() -> f64 {
    1.0
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextExport {
    pub content: String,
    pub color: String,
    pub font_size: f64,
    pub align: String,
    pub background_color: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipExport {
    pub kind: String,
    pub source_path: String,
    pub start: f64,
    pub in_point: f64,
    pub out_point: f64,
    pub transform: TransformExport,
    #[serde(default)]
    pub keyframes: Vec<TransformKeyframeExport>,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub text: Option<TextExport>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackExport {
    pub clips: Vec<ClipExport>,
}

#[cfg(target_os = "windows")]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hide_console(_cmd: &mut Command) {}

fn run_command(program: &str, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    hide_console(&mut cmd);
    cmd.output()
        .map_err(|e| format!("failed to run {}: {}", program, e))
}

#[tauri::command]
fn probe_media(path: String) -> Result<VideoInfo, String> {
    let output = run_command(
        "ffprobe",
        &[
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            &path,
        ],
    )?;

    if !output.status.success() {
        return Err(format!(
            "ffprobe failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let json: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("failed to parse ffprobe output: {}", e))?;

    // Static images have no duration field (or report "N/A"); default to 0 rather
    // than failing, so width/height can still be read for aspect-ratio sizing.
    let duration: f64 = json["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0.0);

    let video_stream = json["streams"]
        .as_array()
        .and_then(|streams| streams.iter().find(|s| s["codec_type"] == "video"));

    let width = video_stream.and_then(|s| s["width"].as_u64()).unwrap_or(0) as u32;
    let height = video_stream.and_then(|s| s["height"].as_u64()).unwrap_or(0) as u32;

    Ok(VideoInfo {
        duration,
        width,
        height,
    })
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("falha ao salvar {}: {}", path, e))
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("falha ao abrir {}: {}", path, e))
}

#[tauri::command]
fn get_autosave_path(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("autosave.json").to_string_lossy().to_string())
}

#[tauri::command]
fn delete_file_if_exists(path: String) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// Decodes an asset's audio to raw mono PCM at a low sample rate (plenty of
// resolution for a waveform thumbnail, far less data than the source) and
// reduces it to `peak_count` normalized (0..1) peak samples. Doing this in
// ffmpeg instead of fetching the whole file into the webview and decoding it
// there (the previous approach) keeps memory bounded regardless of the
// source file's size or bitrate.
#[tauri::command]
fn compute_waveform(path: String, peak_count: usize) -> Result<Vec<f64>, String> {
    const SAMPLE_RATE: u32 = 8000;
    let peak_count = peak_count.max(1);

    let output = run_command(
        "ffmpeg",
        &[
            "-v",
            "error",
            "-i",
            &path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            &SAMPLE_RATE.to_string(),
            "-f",
            "s16le",
            "-",
        ],
    )?;
    if !output.status.success() {
        return Err(format!("ffmpeg falhou ao ler áudio: {}", String::from_utf8_lossy(&output.stderr)));
    }

    let samples: Vec<i16> = output.stdout.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
    if samples.is_empty() {
        return Ok(vec![0.0; peak_count]);
    }

    let samples_per_peak = (samples.len() / peak_count).max(1);
    let peaks = (0..peak_count)
        .map(|i| {
            let start = i * samples_per_peak;
            if start >= samples.len() {
                return 0.0;
            }
            let end = (start + samples_per_peak).min(samples.len());
            let max = samples[start..end].iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
            max as f64 / i16::MAX as f64
        })
        .collect();
    Ok(peaks)
}

struct PlacedClip<'a> {
    clip: &'a ClipExport,
    start: f64,
    duration: f64,
}

// Splits a text clip's local-time duration into content windows: the base
// text until the first keyframe that overrides it, then each override's text
// until the next one (or the clip's end). A keyframe's text is a step change,
// not interpolated — text can't be blended — matching the frontend's
// resolveTextContent.
fn text_breakpoints(base_content: &str, keyframes: &[TransformKeyframeExport], duration: f64) -> Vec<(f64, f64, String)> {
    let mut points: Vec<(f64, &str)> = keyframes
        .iter()
        .filter_map(|k| k.text.as_deref().map(|t| (k.time.clamp(0.0, duration), t)))
        .collect();
    points.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    // Keep the last override at any given instant (near-duplicate times).
    let mut deduped: Vec<(f64, &str)> = Vec::new();
    for (t, c) in points.drain(..) {
        if let Some(last) = deduped.last_mut()
            && (last.0 - t).abs() < 1e-6
        {
            *last = (t, c);
            continue;
        }
        deduped.push((t, c));
    }

    if deduped.is_empty() {
        return vec![(0.0, duration, base_content.to_string())];
    }

    let mut windows = Vec::new();
    if deduped[0].0 > 1e-6 {
        windows.push((0.0, deduped[0].0, base_content.to_string()));
    }
    for (i, (time, content)) in deduped.iter().enumerate() {
        let next = deduped.get(i + 1).map(|p| p.0).unwrap_or(duration);
        if next > *time {
            windows.push((*time, next, content.to_string()));
        }
    }
    windows
}

// ffmpeg filtergraph syntax treats `:` as an option separator and `\` as an
// escape character; both appear in ordinary Windows paths (`C:\Users\...`).
// Forward slashes are accepted in path components on every platform ffmpeg
// runs on, so swapping them out sidesteps backslash-escaping entirely, leaving
// only the drive-letter colon to escape.
fn escape_ffmpeg_path(path: &str) -> String {
    path.replace('\\', "/").replace(':', "\\:")
}

// drawtext (and the filter graph as a whole) needs a real font file path, not
// just a family name: most ffmpeg builds have libfreetype but not fontconfig,
// so `font=` by family name is not reliable across builds, while `fontfile=`
// always works. Tries a handful of common system font locations per platform.
fn find_system_font() -> Option<String> {
    const CANDIDATES: &[&str] = &[
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/Library/Fonts/Arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ];
    CANDIDATES
        .iter()
        .find(|p| std::path::Path::new(p).exists())
        .map(|s| s.to_string())
}

// ffmpeg's atempo filter only accepts a factor in [0.5, 2.0]; reaching values
// outside that range means chaining several atempo instances, each within
// range, whose product is the requested factor.
fn atempo_chain(mut factor: f64) -> Vec<String> {
    let mut parts = Vec::new();
    if !factor.is_finite() || factor <= 0.0 {
        factor = 1.0;
    }
    while factor < 0.5 {
        parts.push("atempo=0.5".to_string());
        factor /= 0.5;
    }
    while factor > 2.0 {
        parts.push("atempo=2.0".to_string());
        factor /= 2.0;
    }
    parts.push(format!("atempo={:.6}", factor));
    parts
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VideoEncoder {
    Nvenc,
    Qsv,
    Amf,
    Software,
}

// Quality/rate-control flags per encoder. Deliberately the *only* place these
// are defined: detect_hardware_encoder() probes a real encode with these same
// flags, so if a particular ffmpeg build/driver rejects them the probe fails
// and that encoder is never selected for the real export either.
fn encoder_video_args(encoder: VideoEncoder) -> Vec<String> {
    match encoder {
        VideoEncoder::Nvenc => {
            vec!["-c:v", "h264_nvenc", "-rc", "vbr", "-cq", "20", "-b:v", "0"]
        }
        VideoEncoder::Qsv => vec!["-c:v", "h264_qsv", "-global_quality", "20"],
        VideoEncoder::Amf => vec!["-c:v", "h264_amf", "-rc", "cqp", "-qp_i", "20", "-qp_p", "20"],
        VideoEncoder::Software => vec!["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
    }
    .into_iter()
    .map(str::to_string)
    .collect()
}

// Tries to encode one throwaway frame with the given encoder; only a real
// successful encode counts, since an encoder can be compiled into ffmpeg
// without the hardware/driver actually being present (the call simply fails
// at run time in that case, which is what this catches).
fn probe_encoder_works(encoder: VideoEncoder) -> bool {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=0.1", "-frames:v", "1"]);
    cmd.args(encoder_video_args(encoder));
    cmd.args(["-pix_fmt", "yuv420p", "-f", "null", "-"]);
    hide_console(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

static DETECTED_ENCODER: std::sync::OnceLock<VideoEncoder> = std::sync::OnceLock::new();

// Picks the first working hardware encoder (NVIDIA, then Intel Quick Sync,
// then AMD), falling back to the software x264 encoder when none of them
// actually work on this machine. Cached for the process's lifetime so repeat
// exports in the same session don't re-probe every time.
fn hardware_encoder() -> VideoEncoder {
    *DETECTED_ENCODER.get_or_init(|| {
        for candidate in [VideoEncoder::Nvenc, VideoEncoder::Qsv, VideoEncoder::Amf] {
            if probe_encoder_works(candidate) {
                return candidate;
            }
        }
        VideoEncoder::Software
    })
}

fn even_dim(v: f64) -> i64 {
    let r = (v.round() as i64).max(2);
    if r % 2 == 0 {
        r
    } else {
        r + 1
    }
}

// The on-screen bounding box of a `w` x `h` rectangle rotated by `degrees`.
fn rotated_bbox(w: f64, h: f64, degrees: f64) -> (f64, f64) {
    let rad = degrees.to_radians();
    let rot_w = (w * rad.cos()).abs() + (h * rad.sin()).abs();
    let rot_h = (w * rad.sin()).abs() + (h * rad.cos()).abs();
    (rot_w, rot_h)
}

// Builds an ffmpeg time expression (in terms of the output timeline's `t`) for one
// position axis (x or y), piecewise-linearly interpolating between keyframes. Each
// keyframe's `time` is local to the clip, so it's offset by `global_start` (the
// clip's start on the exported timeline). With no keyframes, falls back to a
// constant. Before the first keyframe / after the last, the value holds steady.
fn position_axis_expr(keyframes: &[(f64, f64)], global_start: f64, fallback: f64) -> String {
    if keyframes.is_empty() {
        return format!("{:.3}", fallback);
    }
    let mut sorted = keyframes.to_vec();
    sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());

    if sorted.len() == 1 {
        return format!("{:.3}", sorted[0].1);
    }

    let last = sorted.len() - 1;
    let mut expr = format!("{:.3}", sorted[last].1);
    for i in (0..last).rev() {
        let (t0, v0) = sorted[i];
        let (t1, v1) = sorted[i + 1];
        let boundary = global_start + t1;
        let span = (t1 - t0).max(0.001);
        let segment = format!(
            "({v0:.3}+({v1:.3}-{v0:.3})*(t-{seg_start:.3})/{span:.3})",
            v0 = v0,
            v1 = v1,
            seg_start = global_start + t0,
            span = span
        );
        expr = format!("if(lte(t,{boundary:.3}),{segment},{expr})", boundary = boundary, segment = segment, expr = expr);
    }
    let first_boundary = global_start + sorted[0].0;
    format!(
        "if(lt(t,{boundary:.3}),{value:.3},{expr})",
        boundary = first_boundary,
        value = sorted[0].1,
        expr = expr
    )
}

#[tauri::command]
fn export_timeline(
    app: tauri::AppHandle,
    tracks: Vec<TrackExport>,
    output_path: String,
    canvas_width: u32,
    canvas_height: u32,
) -> Result<(), String> {
    let mut placed: Vec<PlacedClip> = Vec::new();
    let mut total_duration = 0.0_f64;

    for track in tracks.iter().rev() {
        for clip in &track.clips {
            // in_point/out_point are source-time; speed compresses/stretches
            // that range into less/more timeline time (same relationship the
            // frontend's segmentDuration() uses), so PlacedClip.duration here
            // is timeline duration, not raw source length.
            let speed = clip.speed.max(0.01);
            let duration = ((clip.out_point - clip.in_point) / speed).max(0.0);
            if duration > 0.0 {
                let start = clip.start.max(0.0);
                total_duration = total_duration.max(start + duration);
                placed.push(PlacedClip { clip, start, duration });
            }
        }
    }

    if placed.is_empty() || total_duration <= 0.0 {
        return Err("no clips to export".into());
    }

    let mut args: Vec<String> = vec!["-y".into()];

    // Input 0: a black canvas acting as the base layer for the whole timeline.
    args.push("-f".into());
    args.push("lavfi".into());
    args.push("-t".into());
    args.push(format!("{:.3}", total_duration));
    args.push("-i".into());
    args.push(format!("color=c=black:s={}x{}:r=30", canvas_width, canvas_height));

    let mut filter_parts: Vec<String> = Vec::new();
    let mut audio_labels: Vec<String> = Vec::new();
    let mut video_label = "0:v".to_string();
    let mut text_temp_files: Vec<std::path::PathBuf> = Vec::new();
    // Text clips contribute no ffmpeg `-i` input (they're drawn directly onto
    // the composited video), so the input index must be tracked separately
    // from the clip's position in `placed`.
    let mut next_input_index: usize = 1;

    for (i, pc) in placed.iter().enumerate() {
        let clip = pc.clip;
        let start = pc.start.max(0.0);
        let end = start + pc.duration;

        if clip.kind == "text" {
            let Some(text) = &clip.text else { continue };
            let Some(font) = find_system_font() else {
                return Err("Nenhuma fonte encontrada no sistema para renderizar texto.".into());
            };
            let font_escaped = escape_ffmpeg_path(&font);

            let x_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.x)).collect();
            let y_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.y)).collect();
            let width_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.width)).collect();
            let height_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.height)).collect();
            let opacity_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.opacity)).collect();

            let x_expr = position_axis_expr(&x_keyframes, start, clip.transform.x);
            let y_expr = position_axis_expr(&y_keyframes, start, clip.transform.y);
            let w_expr = position_axis_expr(&width_keyframes, start, clip.transform.width);
            let h_expr = position_axis_expr(&height_keyframes, start, clip.transform.height);
            let opacity_expr = position_axis_expr(&opacity_keyframes, start, clip.transform.opacity);
            let alpha_part = format!("alpha='clip(({}),0,1)'", opacity_expr);

            let box_part = if text.background_color.trim().is_empty()
                || text.background_color.trim().eq_ignore_ascii_case("transparent")
            {
                "box=0".to_string()
            } else {
                format!("box=1:boxcolor={}", text.background_color)
            };

            // The displayed text can change over time (a keyframe's `text`
            // overrides it from that instant on, a step change rather than an
            // interpolation); each window gets its own chained drawtext filters,
            // enabled only while that window is active, instead of one filter
            // spanning the whole clip.
            let windows = text_breakpoints(&text.content, &clip.keyframes, pc.duration);

            for (wi, (local_start, local_end, content)) in windows.iter().enumerate() {
                // No native word-wrap: each manual line (from the user's own line
                // breaks) becomes its own chained drawtext filter — rendering one
                // filter per embedded "\n" in a single textfile instead draws a
                // stray glyph for the newline character itself on some builds.
                let lines: Vec<&str> = content.split('\n').collect();
                let line_height = text.font_size * 1.3;
                let block_height = line_height * lines.len() as f64;
                let win_start = start + local_start;
                let win_end = start + local_end;

                for (li, line) in lines.iter().enumerate() {
                    let tmp_path = std::env::temp_dir().join(format!("ved_text_{}_{}_{}.txt", i, wi, li));
                    std::fs::write(&tmp_path, line).map_err(|e| format!("falha ao preparar texto: {}", e))?;
                    let text_file_escaped = escape_ffmpeg_path(&tmp_path.to_string_lossy());
                    text_temp_files.push(tmp_path);

                    let final_x = match text.align.as_str() {
                        "left" => format!("(({}))", x_expr),
                        "right" => format!("((({})+({}))-text_w)", x_expr, w_expr),
                        _ => format!("((({})+(({})-text_w)/2))", x_expr, w_expr),
                    };
                    let final_y = format!(
                        "((({})+(({})-{:.3})/2)+{:.3})",
                        y_expr,
                        h_expr,
                        block_height,
                        li as f64 * line_height
                    );

                    let out_label = format!("ov{}_{}_{}", i, wi, li);
                    filter_parts.push(format!(
                        "[{}]drawtext=fontfile='{}':textfile='{}':fontcolor={}:fontsize={}:{}:{}:x='{}':y='{}':enable='between(t,{:.3},{:.3})'[{}]",
                        video_label,
                        font_escaped,
                        text_file_escaped,
                        text.color,
                        text.font_size.round().max(1.0) as i64,
                        box_part,
                        alpha_part,
                        final_x,
                        final_y,
                        win_start,
                        win_end,
                        out_label
                    ));
                    video_label = out_label;
                }
            }
            continue;
        }

        let input_index = next_input_index;
        next_input_index += 1;

        let speed = clip.speed.max(0.01);

        if clip.kind == "image" {
            args.push("-loop".into());
            args.push("1".into());
            args.push("-t".into());
            args.push(format!("{:.3}", pc.duration));
            args.push("-i".into());
            args.push(clip.source_path.clone());
        } else {
            // Read the raw (un-sped-up) source range here — `pc.duration` is
            // timeline time, already divided by speed; setpts/atempo below
            // compress or stretch this same source material back down (or up)
            // to that timeline duration.
            let source_duration = (clip.out_point - clip.in_point).max(0.0);
            args.push("-ss".into());
            args.push(format!("{:.3}", clip.in_point));
            args.push("-t".into());
            args.push(format!("{:.3}", source_duration));
            args.push("-i".into());
            args.push(clip.source_path.clone());
        }

        let has_keyframes = !clip.keyframes.is_empty();

        if clip.kind == "video" || clip.kind == "audio" {
            let ms = (start * 1000.0).round() as i64;
            let label = format!("a{}", i);
            let volume_filter = if has_keyframes {
                let volume_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.volume)).collect();
                let volume_expr = position_axis_expr(&volume_keyframes, start, clip.volume);
                format!("volume='max(({}),0)':eval=frame", volume_expr)
            } else {
                format!("volume={:.3}", clip.volume.max(0.0))
            };
            // atempo first, on the raw decoded audio, before adelay shifts it
            // into its global timeline position and the (global-time-keyed)
            // volume envelope is applied.
            // atempo_chain always returns at least one filter, so this never needs
            // a no-tempo fallback case.
            let tempo_part = format!("{},", atempo_chain(speed).join(","));
            filter_parts.push(format!(
                "[{}:a]{}adelay={}:all=1,{}[{}]",
                input_index, tempo_part, ms, volume_filter, label
            ));
            audio_labels.push(label);
        }

        if clip.kind == "audio" {
            // Audio-only clip: no visual contribution to the composited video.
            continue;
        }

        // Base (static) dimensions, used for the rotation bounding-box/centering
        // math even when width/height are themselves animated (an approximation:
        // the rotation shift doesn't re-track an animated size).
        let base_w = even_dim(clip.transform.width);
        let base_h = even_dim(clip.transform.height);

        let x_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.x)).collect();
        let y_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.y)).collect();
        let width_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.width)).collect();
        let height_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.height)).collect();
        let opacity_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.opacity)).collect();
        let rotation_keyframes: Vec<(f64, f64)> = clip.keyframes.iter().map(|k| (k.time, k.rotation)).collect();

        // Width/height: a plain even number normally, or a per-frame expression
        // (rounded to even inside the expression itself) when animated.
        let (scale_w, scale_h, eval_frame) = if has_keyframes {
            let w_expr = position_axis_expr(&width_keyframes, start, clip.transform.width);
            let h_expr = position_axis_expr(&height_keyframes, start, clip.transform.height);
            (
                format!("trunc(({})/2)*2", w_expr),
                format!("trunc(({})/2)*2", h_expr),
                ":eval=frame",
            )
        } else {
            (base_w.to_string(), base_h.to_string(), "")
        };

        // Opacity: colorchannelmixer is fast but takes a constant; when animated,
        // fall back to geq to multiply the existing alpha by a time expression.
        let opacity_filter = if has_keyframes {
            let opacity_expr = position_axis_expr(&opacity_keyframes, start, clip.transform.opacity);
            format!(
                "geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*clip({},0,1)'",
                opacity_expr
            )
        } else {
            format!("colorchannelmixer=aa={:.3}", clip.transform.opacity.clamp(0.0, 1.0))
        };

        // Rotation: a constant angle (with ffmpeg's own rotw()/roth() helpers for
        // the output size) or a per-frame expression over a fixed worst-case box
        // sized from every keyframe's angle, so the canvas size stays constant.
        let (x_shift, y_shift, rotate_filter) = if has_keyframes {
            let max_abs_rotation = rotation_keyframes
                .iter()
                .map(|(_, r)| r.abs())
                .fold(clip.transform.rotation.abs(), f64::max);
            let (fixed_w, fixed_h) = rotated_bbox(base_w as f64, base_h as f64, max_abs_rotation);
            if fixed_w - base_w as f64 > 0.5 || fixed_h - base_h as f64 > 0.5 {
                let rot_expr = position_axis_expr(&rotation_keyframes, start, clip.transform.rotation);
                let filter = format!(
                    ",rotate=a='({})*PI/180':fillcolor=none:ow={:.0}:oh={:.0}",
                    rot_expr, fixed_w, fixed_h
                );
                ((fixed_w - base_w as f64) / 2.0, (fixed_h - base_h as f64) / 2.0, filter)
            } else {
                (0.0, 0.0, String::new())
            }
        } else if clip.transform.rotation.abs() > 0.01 {
            let rotation = clip.transform.rotation;
            let (rot_w, rot_h) = rotated_bbox(base_w as f64, base_h as f64, rotation);
            let filter = format!(
                ",rotate={rot:.6}*PI/180:fillcolor=none:ow=rotw({rot:.6}*PI/180):oh=roth({rot:.6}*PI/180)",
                rot = rotation
            );
            ((rot_w - base_w as f64) / 2.0, (rot_h - base_h as f64) / 2.0, filter)
        } else {
            (0.0, 0.0, String::new())
        };

        let mut x_expr = position_axis_expr(&x_keyframes, start, clip.transform.x);
        let mut y_expr = position_axis_expr(&y_keyframes, start, clip.transform.y);
        if x_shift != 0.0 {
            x_expr = format!("(({})-({:.3}))", x_expr, x_shift);
        }
        if y_shift != 0.0 {
            y_expr = format!("(({})-({:.3}))", y_expr, y_shift);
        }

        // (PTS-STARTPTS) is time since this clip's own first frame; dividing by
        // speed compresses/stretches it to the timeline duration PlacedClip.duration
        // already assumed, then the +start/TB term shifts it to this clip's
        // position on the overall timeline.
        let scaled_label = format!("v{}", i);
        filter_parts.push(format!(
            "[{}:v]scale=w='{}':h='{}'{},format=yuva420p,{}{},setpts=(PTS-STARTPTS)/{:.6}+({:.3}/TB)[{}]",
            input_index, scale_w, scale_h, eval_frame, opacity_filter, rotate_filter, speed, start, scaled_label
        ));

        let out_label = format!("ov{}", i);
        filter_parts.push(format!(
            "[{}][{}]overlay=x='{}':y='{}':enable='between(t,{:.3},{:.3})'[{}]",
            video_label, scaled_label, x_expr, y_expr, start, end, out_label
        ));
        video_label = out_label;
    }

    let audio_label = if audio_labels.len() == 1 {
        Some(audio_labels[0].clone())
    } else if audio_labels.len() > 1 {
        let inputs: String = audio_labels.iter().map(|l| format!("[{}]", l)).collect();
        filter_parts.push(format!(
            "{}amix=inputs={}:normalize=0:duration=longest[aout]",
            inputs,
            audio_labels.len()
        ));
        Some("aout".to_string())
    } else {
        None
    };

    args.push("-filter_complex".into());
    args.push(filter_parts.join(";"));
    args.push("-map".into());
    args.push(format!("[{}]", video_label));
    if let Some(a) = &audio_label {
        args.push("-map".into());
        args.push(format!("[{}]", a));
    }

    // Everything above (inputs, filter graph, maps) is encoder-independent;
    // only the tail (video codec, audio codec, output path) changes between
    // the hardware attempt and the software fallback below.
    let has_audio = audio_label.is_some();
    let finish_args = |base: &[String], encoder: VideoEncoder| -> Vec<String> {
        let mut full = base.to_vec();
        full.extend(encoder_video_args(encoder));
        full.push("-pix_fmt".into());
        full.push("yuv420p".into());
        if has_audio {
            full.push("-c:a".into());
            full.push("aac".into());
            full.push("-b:a".into());
            full.push("192k".into());
        }
        // Moves the MP4 moov atom to the front so the file can start playing (in
        // a browser or media player) before it's fully downloaded, instead of
        // only after a trailing index written at the very end of encoding.
        full.push("-movflags".into());
        full.push("+faststart".into());
        full.push("-t".into());
        full.push(format!("{:.3}", total_duration));
        full.push("-nostats".into());
        full.push("-progress".into());
        full.push("pipe:1".into());
        full.push(output_path.clone());
        full
    };

    let encoder = hardware_encoder();
    let mut result = run_ffmpeg_with_progress(&finish_args(&args, encoder), total_duration, &app);
    // A hardware encoder can pass the tiny startup probe yet still fail on a
    // real timeline (e.g. a resolution/pixel format it doesn't support, or a
    // driver that's flaky under load) — fall back to the software encoder
    // rather than losing the whole export.
    if result.is_err() && encoder != VideoEncoder::Software {
        result = run_ffmpeg_with_progress(&finish_args(&args, VideoEncoder::Software), total_duration, &app);
    }
    for path in &text_temp_files {
        let _ = std::fs::remove_file(path);
    }
    result
}

// Runs ffmpeg as a child process, streaming `-progress pipe:1` key=value lines
// from stdout as `export-progress` events while stderr (ffmpeg's own log, used
// only for the error message on failure) is drained concurrently so neither
// pipe's buffer fills up and stalls the process.
fn run_ffmpeg_with_progress(args: &[String], total_duration: f64, app: &tauri::AppHandle) -> Result<(), String> {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(args);
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("failed to run ffmpeg: {}", e))?;

    let stdout = child.stdout.take().expect("stdout was piped");
    let app_for_progress = app.clone();
    let progress_thread = std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(Ok(us)) = line.strip_prefix("out_time_ms=").map(|rest| rest.trim().parse::<i64>()) {
                let seconds = (us.max(0) as f64) / 1_000_000.0;
                let percent = if total_duration > 0.0 {
                    (seconds / total_duration * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };
                let _ = app_for_progress.emit(
                    "export-progress",
                    ExportProgress { percent, out_time_seconds: seconds, total_seconds: total_duration },
                );
            }
        }
    });

    let mut stderr_output = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut stderr_output);
    }

    let status = child.wait().map_err(|e| format!("ffmpeg wait failed: {}", e))?;
    let _ = progress_thread.join();

    if !status.success() {
        return Err(format!("ffmpeg failed: {}", stderr_output));
    }
    let _ = app.emit(
        "export-progress",
        ExportProgress { percent: 100.0, out_time_seconds: total_duration, total_seconds: total_duration },
    );
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            probe_media,
            export_timeline,
            write_text_file,
            read_text_file,
            get_autosave_path,
            delete_file_if_exists,
            compute_waveform
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
