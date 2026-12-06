"""Narration: synthesise, verify, and standardise each scene's voice track.

Kept separate from the assembler so the only network-touching stage can be run
and inspected on its own: `python scripts/demo_narration.py`.

Design rule: a scene's audio is *proven good before* anything downstream touches
it. Every clip is converted to 48 kHz / stereo / pcm_s16le and then measured for
duration and loudness. A clip that fails is thrown away and re-synthesised, and
if the network model keeps failing the Windows speech synthesiser is used
instead. Nothing silent or truncated can reach the film.

No `silenceremove` filter is used: it strips every pause it finds, which eats
soft consonants, plosive tails and the breath that makes speech readable. The
only silence removed is the mechanical padding edge-tts and SAPI add at the very
start and very end of a clip (`trim_edges`), so `LEAD`/`TRAIL` are the whole gap
between scenes rather than a guess stacked on top of the engine's own padding.
"""

from __future__ import annotations

import json
import math
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

import demo_storyboard as storyboard

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORK = ROOT / ".scratch" / "video"
AUDIO = WORK / "audio"

# Standard intermediate format. Every scene's voice is normalised to this before
# it is measured or muxed, so nothing downstream sees a codec quirk.
SAMPLE_RATE = 48000
CHANNELS = 2
SAMPLE_FMT = "pcm_s16le"

# Acceptance thresholds. A real spoken sentence is far above these; a failed
# synthesis (empty file, click, or a few frames of noise) is far below.
MIN_SECONDS = 2.0
MIN_MEAN_DB = -35.0
MIN_PEAK_DB = -15.0
ATTEMPTS = 3


def ffmpeg() -> str:
    try:
        import imageio_ffmpeg
    except ImportError:  # pragma: no cover - dependency hint
        raise SystemExit("imageio-ffmpeg is missing: python -m pip install imageio-ffmpeg")
    return imageio_ffmpeg.get_ffmpeg_exe()


def ffprobe() -> str | None:
    """Locate ffprobe next to ffmpeg, or on PATH.

    imageio-ffmpeg ships only the encoder, so probing falls back to ffmpeg's own
    `-i` banner when ffprobe is genuinely absent.
    """
    found = shutil.which("ffprobe")
    if found:
        return found
    beside = pathlib.Path(ffmpeg()).parent / "ffprobe.exe"
    if beside.is_file():
        return str(beside)
    return None


def run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")


def probe_audio(path: pathlib.Path) -> dict:
    """Duration in seconds, via ffprobe when available."""
    probe = ffprobe()
    if probe:
        completed = run(
            [
                probe, "-v", "error",
                "-select_streams", "a:0",
                "-show_entries", "stream=duration,sample_rate,channels,codec_name",
                "-of", "json", str(path),
            ]
        )
        if completed.returncode == 0 and completed.stdout.strip():
            try:
                stream = json.loads(completed.stdout)["streams"][0]
                duration = float(stream.get("duration") or 0.0)
                if duration > 0:
                    return {
                        "duration": duration,
                        "sampleRate": int(stream.get("sample_rate") or 0),
                        "channels": int(stream.get("channels") or 0),
                        "codec": stream.get("codec_name"),
                    }
            except (KeyError, IndexError, ValueError, json.JSONDecodeError):
                pass

    # Fallback: parse the encoder banner, which carries the real stream params.
    info = run([ffmpeg(), "-hide_banner", "-i", str(path)]).stderr
    result: dict = {"duration": 0.0}
    for line in info.splitlines():
        if "Duration:" in line:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            hours, minutes, seconds = stamp.split(":")
            result["duration"] = round(int(hours) * 3600 + int(minutes) * 60 + float(seconds), 6)
        if "Audio:" in line:
            rate = re.search(r"(\d+) Hz", line)
            if rate:
                result["sampleRate"] = int(rate.group(1))
            if "stereo" in line:
                result["channels"] = 2
            elif "mono" in line:
                result["channels"] = 1
            channels = re.search(r"(\d+) channels", line)
            if channels:
                result["channels"] = int(channels.group(1))
    return result


def stream_info(path: pathlib.Path) -> dict:
    """Container-level facts for any media file: duration, size, streams.

    Used by the assembler, the verifier and the pipeline summary, so the parsing
    lives in exactly one place. ffprobe is preferred; the ffmpeg banner is the
    fallback because imageio-ffmpeg ships only the encoder.
    """
    info: dict = {"duration": None, "video": False, "audio": False}
    probe = ffprobe()
    if probe:
        completed = run(
            [
                probe, "-v", "error",
                "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate",
                "-of", "json", str(path),
            ]
        )
        if completed.returncode == 0 and completed.stdout.strip():
            try:
                payload = json.loads(completed.stdout)
                duration = payload.get("format", {}).get("duration")
                if duration:
                    info["duration"] = float(duration)
                for stream in payload.get("streams", []):
                    if stream.get("codec_type") == "video" and not info["video"]:
                        info["video"] = True
                        info["width"] = int(stream.get("width") or 0)
                        info["height"] = int(stream.get("height") or 0)
                        rate = stream.get("avg_frame_rate") or stream.get("r_frame_rate") or ""
                        if "/" in rate:
                            num, den = rate.split("/")
                            if float(den or 1) != 0:
                                info["fps"] = round(float(num) / float(den), 3)
                    elif stream.get("codec_type") == "audio":
                        info["audio"] = True
                if info["duration"] and info["video"]:
                    return info
            except (ValueError, KeyError, json.JSONDecodeError):
                pass

    text = run([ffmpeg(), "-hide_banner", "-i", str(path)]).stderr
    for line in text.splitlines():
        if "Duration:" in line and info["duration"] is None:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            hours, minutes, seconds = stamp.split(":")
            info["duration"] = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
        if "Video:" in line:
            info["video"] = True
            for token in line.split(","):
                token = token.strip()
                size = token.split()[0] if token else ""
                if "x" in size:
                    left, _, right = size.partition("x")
                    if left.isdigit() and right.isdigit():
                        info["width"], info["height"] = int(left), int(right)
                if token.endswith("fps"):
                    try:
                        info["fps"] = float(token[:-3])
                    except ValueError:
                        pass
        if "Audio:" in line:
            info["audio"] = True
    return info


def stream_details(path: pathlib.Path) -> dict:
    """Per-stream facts (codec, size, fps, sample rate, channels, pix_fmt).

    `stream_info` answers "is this usable"; this answers "does it meet the spec",
    which is what the acceptance gate needs. ffprobe is preferred; the ffmpeg
    banner is parsed when it is absent, because imageio-ffmpeg ships only the
    encoder and the gate must not silently pass a file it never measured.
    """
    details: dict = {"video": None, "audio": None}

    probe = ffprobe()
    if probe:
        completed = run(
            [
                probe, "-v", "error",
                "-show_entries",
                "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,"
                "sample_rate,channels,duration",
                "-of", "json", str(path),
            ]
        )
        if completed.returncode == 0 and completed.stdout.strip():
            try:
                for stream in json.loads(completed.stdout).get("streams", []):
                    kind = stream.get("codec_type")
                    if kind not in {"video", "audio"} or details[kind]:
                        continue
                    entry = {
                        "codec": stream.get("codec_name"),
                        "duration": float(stream.get("duration") or 0.0),
                    }
                    if kind == "video":
                        rate = stream.get("r_frame_rate") or "0/1"
                        num, _, den = rate.partition("/")
                        entry.update(
                            {
                                "width": int(stream.get("width") or 0),
                                "height": int(stream.get("height") or 0),
                                "pix_fmt": stream.get("pix_fmt"),
                                "rate": rate,
                                "fps": round(float(num) / float(den or 1), 3),
                            }
                        )
                    else:
                        entry.update(
                            {
                                "sample_rate": int(stream.get("sample_rate") or 0),
                                "channels": int(stream.get("channels") or 0),
                            }
                        )
                    details[kind] = entry
            except (ValueError, KeyError, ZeroDivisionError, json.JSONDecodeError):
                details = {"video": None, "audio": None}
        if details["video"] and details["audio"]:
            return details

    # Banner fallback. Parsed per stream line so a file with both streams is
    # described completely rather than taking the first match.
    text = run([ffmpeg(), "-hide_banner", "-i", str(path)]).stderr
    duration = 0.0
    for line in text.splitlines():
        if "Duration:" in line:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            hours, minutes, seconds = stamp.split(":")
            duration = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
            continue

        if "Video:" in line and details["video"] is None:
            entry: dict = {"duration": duration, "fps": None, "rate": None}
            codec = re.search(r"Video:\s*([\w-]+)", line)
            entry["codec"] = codec.group(1) if codec else None
            size = re.search(r"(\d{2,5})x(\d{2,5})", line)
            if size:
                entry["width"], entry["height"] = int(size.group(1)), int(size.group(2))
            pix = re.search(r"(yuv[\w\d]+|rgb\w*|gray\w*)", line)
            entry["pix_fmt"] = pix.group(1) if pix else None
            rate = re.search(r"([\d.]+)\s*fps", line)
            if rate:
                entry["fps"] = float(rate.group(1))
            details["video"] = entry
        elif "Audio:" in line and details["audio"] is None:
            entry = {"duration": duration}
            codec = re.search(r"Audio:\s*([\w-]+)", line)
            entry["codec"] = codec.group(1) if codec else None
            rate = re.search(r"(\d+)\s*Hz", line)
            entry["sample_rate"] = int(rate.group(1)) if rate else 0
            if "stereo" in line:
                entry["channels"] = 2
            elif "mono" in line:
                entry["channels"] = 1
            else:
                channels = re.search(r"(\d+) channels", line)
                entry["channels"] = int(channels.group(1)) if channels else 0
            details["audio"] = entry
    return details


def probe_levels(path: pathlib.Path) -> dict:
    completed = run(
        [
            ffmpeg(), "-hide_banner", "-nostats", "-i", str(path),
            "-af", "volumedetect", "-f", "null", "-",
        ]
    )
    text = completed.stderr
    mean = re.search(r"mean_volume:\s*(-?[\d.]+) dB", text)
    peak = re.search(r"max_volume:\s*(-?[\d.]+) dB", text)
    return {
        "mean": float(mean.group(1)) if mean else -999.0,
        "peak": float(peak.group(1)) if peak else -999.0,
    }


def normalise(raw: pathlib.Path, clean: pathlib.Path) -> pathlib.Path:
    """Convert raw synthesis to 48kHz/stereo/pcm_s16le, preserving every sample.

    `apad`/`atrim` are deliberately absent: this step must be a lossless format
    change, not a duration edit.
    """
    clean.parent.mkdir(parents=True, exist_ok=True)
    completed = run(
        [
            ffmpeg(), "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(raw),
            "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS), "-c:a", SAMPLE_FMT,
            str(clean),
        ]
    )
    if completed.returncode != 0 or not clean.is_file():
        raise RuntimeError(f"normalise failed for {raw.name}: {completed.stderr[-800:]}")
    return clean


# Silence below this level at the very start/end of a clip is engine padding,
# not speech. -50 dB is quiet enough to miss no real breath and loud enough to
# catch the digital silence edge-tts emits at both ends.
EDGE_SILENCE_DB = -50.0
# Never shave more than this from either end: a pathological clip that is mostly
# silence should fail `validate`, not be silently cropped into shape.
MAX_EDGE_TRIM = 0.60


def edge_silence(path: pathlib.Path) -> tuple[float, float]:
    """Seconds of leading and trailing silence, ignoring pauses inside speech.

    `silencedetect` reports every quiet stretch, so only the ones that actually
    touch 0 and the end of the clip are counted. An interior pause between two
    sentences is left completely alone.
    """
    meta = probe_audio(path)
    duration = float(meta.get("duration") or 0.0)
    if duration <= 0:
        return (0.0, 0.0)
    out = run(
        [
            ffmpeg(), "-hide_banner", "-nostats", "-i", str(path),
            "-af", f"silencedetect=noise={EDGE_SILENCE_DB}dB:d=0.05",
            "-f", "null", "-",
        ]
    ).stderr
    starts = [float(m) for m in re.findall(r"silence_start:\s*(-?[\d.]+)", out)]
    ends = [float(m) for m in re.findall(r"silence_end:\s*(-?[\d.]+)", out)]

    head = 0.0
    if starts and starts[0] <= 0.05:
        head = ends[0] if ends else duration
    tail = 0.0
    if starts:
        last_start = starts[-1]
        last_end = ends[-1] if len(ends) == len(starts) else duration
        # A silence that never closes runs to the end of the file.
        if abs(last_end - duration) <= 0.10 or len(ends) < len(starts):
            tail = duration - last_start
    return (round(min(head, MAX_EDGE_TRIM), 4), round(min(tail, MAX_EDGE_TRIM), 4))


def trim_edges(source: pathlib.Path, target: pathlib.Path) -> dict:
    """Remove only the engine's own padding from the head and tail of a clip.

    The interior of the clip is copied sample-for-sample (`-c:a pcm_s16le`), and
    the cut points are placed inside measured digital silence, so no phoneme is
    ever clipped.
    """
    head, tail = edge_silence(source)
    meta = probe_audio(source)
    duration = float(meta.get("duration") or 0.0)
    keep = round(duration - head - tail, 4)
    if keep < MIN_SECONDS:
        raise RuntimeError(
            f"{source.name}: only {keep:.2f}s of speech after trimming "
            f"{head:.2f}s head / {tail:.2f}s tail"
        )
    completed = run(
        [
            ffmpeg(), "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(source),
            "-af", (
                f"atrim=start={head:.4f}:end={round(duration - tail, 4):.4f},"
                f"asetpts=PTS-STARTPTS"
            ),
            "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS), "-c:a", SAMPLE_FMT,
            str(target),
        ]
    )
    if completed.returncode != 0 or not target.is_file():
        raise RuntimeError(f"edge trim failed for {source.name}: {completed.stderr[-600:]}")
    return {"headTrim": head, "tailTrim": tail, "speech": keep}


def validate(path: pathlib.Path) -> tuple[bool, dict, str]:
    """True when the clip is long enough and actually contains speech."""
    meta = probe_audio(path)
    levels = probe_levels(path)
    detail = {
        "duration": meta["duration"],
        "sampleRate": meta.get("sampleRate"),
        "channels": meta.get("channels"),
        "mean": levels["mean"],
        "peak": levels["peak"],
    }
    problems = []
    if detail["duration"] < MIN_SECONDS:
        problems.append(f"duration {detail['duration']:.2f}s < {MIN_SECONDS}s")
    if detail["mean"] <= MIN_MEAN_DB:
        problems.append(f"mean {detail['mean']:.1f} dB <= {MIN_MEAN_DB} dB")
    if detail["peak"] <= MIN_PEAK_DB:
        problems.append(f"peak {detail['peak']:.1f} dB <= {MIN_PEAK_DB} dB")
    return (not problems), detail, "; ".join(problems)


def sapi_synthesis(text: str, target: pathlib.Path) -> None:
    """Last-resort offline synthesis via Windows SAPI.

    `SetOutputToWaveFile` writes a RIFF header that is only correct once the
    stream is disposed, hence the explicit `Dispose()` — without it the WAV is
    truncated at however many bytes happened to be buffered.
    """
    if not shutil.which("powershell"):
        raise RuntimeError("Windows SAPI unavailable (no powershell)")

    script = (
        "Add-Type -AssemblyName System.Speech;"
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        "$s.Rate = 0;"
        "$s.Volume = 100;"
        f"$s.SetOutputToWaveFile('{target}');"
        "$s.Speak([Console]::In.ReadToEnd());"
        "$s.Dispose();"
    )
    completed = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        input=text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if completed.returncode != 0 or not target.is_file() or target.stat().st_size < 1024:
        raise RuntimeError(f"SAPI failed: {completed.stderr.strip()[:400]}")


async def _edge_tts(text: str, target: pathlib.Path) -> None:
    import edge_tts

    # A fresh communicator (and therefore a fresh websocket) per attempt; a
    # half-closed session is a common cause of a short or silent clip.
    communicate = edge_tts.Communicate(text, storyboard.VOICE, rate=storyboard.RATE)
    await communicate.save(str(target))


async def synthesise_scene(text: str, scene_id: str, scene_dir: pathlib.Path) -> dict:
    """Produce one verified scene WAV, retrying then falling back to SAPI.

    Each attempt is normalised to the standard format, stripped of the engine's
    own head/tail padding, then measured. Only a clip that passes is kept, so the
    file left in `AUDIO` is always film-grade.
    """
    clean = AUDIO / f"{scene_id}_clean.wav"
    attempts: list[str] = []

    def finish(engine: str, attempt: int, staged: pathlib.Path, detail: dict) -> dict:
        trim = trim_edges(staged, clean)
        ok, final, why = validate(clean)
        if not ok:
            raise RuntimeError(f"trimmed clip invalid ({why})")
        print(
            f"  {scene_id}: {engine} ok  {final['duration']:6.2f}s  "
            f"{final['sampleRate']}Hz/{final['channels']}ch  "
            f"mean {final['mean']:.1f} dB  peak {final['peak']:.1f} dB  "
            f"(padded {detail['duration']:.2f}s, -{trim['headTrim']:.2f}/"
            f"-{trim['tailTrim']:.2f})"
        )
        return {"engine": engine, "attempts": attempt, "trim": trim, **final}

    for attempt in range(1, ATTEMPTS + 1):
        raw = scene_dir / f"{scene_id}_attempt{attempt}.mp3"
        staged = scene_dir / f"{scene_id}_attempt{attempt}.wav"
        try:
            await _edge_tts(text, raw)
        except Exception as error:  # noqa: BLE001 - network/TLS/service errors all retry
            attempts.append(f"try{attempt} edge-tts raised: {str(error)[:120]}")
            continue

        try:
            normalise(raw, staged)
            ok, detail, why = validate(staged)
            if ok:
                return finish("edge-tts", attempt, staged, detail)
            attempts.append(f"try{attempt} invalid before trim ({why})")
        except RuntimeError as error:
            attempts.append(f"try{attempt} {str(error)[:160]}")

    # Offline fallback.
    for attempt in range(1, ATTEMPTS + 1):
        raw = scene_dir / f"{scene_id}_sapi{attempt}.wav"
        staged = scene_dir / f"{scene_id}_sapi{attempt}_flat.wav"
        try:
            sapi_synthesis(text, raw)
            normalise(raw, staged)
            ok, detail, why = validate(staged)
            if ok:
                return finish("sapi", attempt, staged, detail)
            attempts.append(f"sapi{attempt} invalid before trim ({why})")
        except RuntimeError as error:
            attempts.append(f"sapi{attempt} {str(error)[:160]}")

    raise SystemExit(
        f"{scene_id}: no usable narration after {ATTEMPTS} edge-tts and "
        f"{ATTEMPTS} SAPI attempts:\n  " + "\n  ".join(attempts)
    )


CUE_CHARS = 44
# A cue may overshoot the target width a little when that buys a clause boundary,
# but never enough to spill onto a third line in the lower third of the frame.
CUE_SLACK = 8
# Below this a cue is on screen for barely a second and reads as a flicker, so a
# cut that short is only taken when there is no wider option.
CUE_MIN = 24
# Words a line should not end on: leaving a bare article or preposition at the
# end of a cue reads like a typo ("...problems at once: a" / "critical CVE...").
CUE_NOT_FINAL = {
    "a", "an", "the", "of", "to", "in", "on", "at", "for", "from", "by", "with",
    "and", "or", "but", "that", "which", "this", "these", "those", "its", "is",
    "are", "was", "were", "be", "as", "so", "than", "then", "into", "over",
    "under", "through", "across", "both", "not", "no", "every", "each",
    "you", "we", "it", "if", "when", "while", "because", "what", "who",
}


def captions(text: str, duration: float) -> list[dict]:
    """Split narration into cues that break where a reader would pause.

    A cue prefers to end on punctuation (comma, colon, sentence end) at a width
    near `CUE_CHARS`; failing that, it ends on the last word that isn't a
    function word, so it never dangles on "a" or "the". An em dash becomes a
    comma, because a dash at the end of a subtitle line looks like a truncation.
    """
    cleaned = text.replace("\u2014", ",").replace(" ,", ",")
    raw = cleaned.split()
    words: list[str] = []
    for token in raw:
        if token in {",", ";", ":", ".", "?", "!"} and words:
            words[-1] += token
        else:
            words.append(token)

    def ends_clause(word: str) -> bool:
        return word.endswith((",", ";", ":", ".", "?", "!"))

    def is_function(word: str) -> bool:
        return word.strip(",.;:?!").lower() in CUE_NOT_FINAL

    chunks: list[str] = []
    start = 0
    total = len(words)
    while start < total:
        length = 0
        furthest = start
        while furthest < total and length + len(words[furthest]) + 1 <= CUE_CHARS + CUE_SLACK:
            length += len(words[furthest]) + 1
            furthest += 1
        if furthest >= total:
            chunks.append(" ".join(words[start:]))
            break

        # Score every legal cut: punctuation is best, a mid-width clause is next,
        # and a cut on a function word is worst. Distance from the target width
        # breaks ties, so cues stay visually even.
        best_index, best_score = None, None
        for cut in range(start + 2, furthest + 1):
            width = len(" ".join(words[start:cut]))
            if width > CUE_CHARS + CUE_SLACK:
                break
            score = -abs(width - CUE_CHARS)
            if ends_clause(words[cut - 1]):
                score += 40
            if is_function(words[cut - 1]):
                score -= 35
            if width < CUE_MIN:
                score -= 25
            if cut == furthest:
                score -= 6  # don't fill the line to the brim by default
            if best_score is None or score > best_score:
                best_index, best_score = cut, score

        cut = best_index or furthest
        chunks.append(" ".join(words[start:cut]))
        start = cut

    # Merge a stub tail into the previous cue rather than leaving 2-3 words alone.
    if len(chunks) > 1 and len(chunks[-1]) < 16:
        merged = f"{chunks[-2]} {chunks[-1]}"
        if len(merged) <= CUE_CHARS + CUE_SLACK + 12:
            chunks = chunks[:-2] + [merged]

    total_chars = sum(len(chunk) for chunk in chunks) or 1
    result = []
    cursor = storyboard.LEAD
    for index, chunk in enumerate(chunks):
        share = len(chunk) / total_chars
        end = storyboard.LEAD + duration if index == len(chunks) - 1 else cursor + duration * share
        result.append({"at": round(cursor, 3), "until": round(end, 3), "text": chunk})
        cursor = end
    return result


async def synthesise() -> None:
    AUDIO.mkdir(parents=True, exist_ok=True)
    manifest_path = WORK / "manifest.json"
    previous = {}
    if manifest_path.is_file():
        try:
            previous = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            previous = {}

    # Raw synthesis is scratch; only the *_clean.wav files are kept. Kept under
    # WORK rather than the system temp dir: a real temp path with spaces broke
    # SAPI's SetOutputToWaveFile, and `.scratch` is already gitignored.
    scene_dir = WORK / "tts-raw"
    shutil.rmtree(scene_dir, ignore_errors=True)
    scene_dir.mkdir(parents=True, exist_ok=True)
    scenes = []
    total_audio = 0.0

    try:
        for scene in storyboard.SCENES:
            text = scene["narration"]
            info = await synthesise_scene(text, scene["id"], scene_dir)
            target = storyboard.target_duration(info["duration"])
            total_audio += info["duration"]

            merged = dict(scene)
            merged.pop("narration", None)
            merged.update(
                {
                    "audioFile": f"{scene['id']}_clean.wav",
                    "audioDuration": round(info["duration"], 3),
                    "targetDuration": target,
                    "lead": storyboard.LEAD,
                    "trail": storyboard.TRAIL,
                    "engine": info["engine"],
                    "attempts": info["attempts"],
                    "levels": {"mean": info["mean"], "peak": info["peak"]},
                    "captions": captions(text, info["duration"]),
                }
            )
            scenes.append(merged)
            print(f"  {scene['id']}: target {target:6.2f}s  (voice {info['duration']:.2f}s)")

        outro = dict(storyboard.OUTRO)
        outro_text = outro["narration"]
        info = await synthesise_scene(outro_text, "outro", scene_dir)
        total_audio += info["duration"]
        target = storyboard.target_duration(info["duration"])
        outro.pop("narration", None)
        outro.update(
            {
                "audioFile": "outro_clean.wav",
                "audioDuration": round(info["duration"], 3),
                "targetDuration": target,
                "lead": storyboard.LEAD,
                "trail": storyboard.TRAIL,
                "engine": info["engine"],
                "attempts": info["attempts"],
                "levels": {"mean": info["mean"], "peak": info["peak"]},
                "captions": captions(outro_text, info["duration"]),
            }
        )
        print(f"  outro: target {target:6.2f}s  (voice {info['duration']:.2f}s)")
    finally:
        # Only the raw takes are scratch; the *_clean.wav files stay in AUDIO.
        shutil.rmtree(scene_dir, ignore_errors=True)

    manifest = {
        "voice": storyboard.VOICE,
        "rate": storyboard.RATE,
        "width": storyboard.WIDTH,
        "height": storyboard.HEIGHT,
        "fps": storyboard.FPS,
        "lead": storyboard.LEAD,
        "trail": storyboard.TRAIL,
        "intro": storyboard.INTRO,
        "outro": outro,
        "scenes": scenes,
    }

    manifest["total"] = round(
        storyboard.INTRO_SECONDS
        + sum(scene["targetDuration"] for scene in scenes)
        + outro["targetDuration"],
        4,
    )
    manifest["speechTotal"] = round(total_audio, 4)
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    gaps = [scene["targetDuration"] for scene in scenes] + [outro["targetDuration"]]
    print(f"\n  intro {storyboard.INTRO_SECONDS:.2f}s")
    print(f"  speech {total_audio:.2f}s across {len(gaps)} voiced segments")
    print(f"  longest silence around speech: {storyboard.PAD:.2f}s")
    print(f"  TOTAL {manifest['total']:.2f}s (must stay under 120.0)")
    if manifest["total"] >= 120:
        raise SystemExit(f"Storyboard is {manifest['total']:.2f}s, over the 120s cap")
    if previous.get("total") and abs(previous["total"] - manifest["total"]) > 0.01:
        print(f"  (previous run was {previous['total']:.2f}s)")
    print(f"  manifest -> {manifest_path.relative_to(ROOT)}")


def main() -> int:
    if sys.argv[1:] and sys.argv[1] not in {"all", "narrate", "--force"}:
        print(f"usage: python {pathlib.Path(__file__).name} [narrate]", file=sys.stderr)
        return 2
    if "--force" in sys.argv:
        for stale in (AUDIO.glob("*") if AUDIO.is_dir() else []):
            if stale.is_file():
                stale.unlink()
    import asyncio

    print("Synthesising narration with edge-tts (fallback: Windows SAPI) ...")
    asyncio.run(synthesise())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
