"""Assemble the demo film: audio-first timing, one encode, one filtergraph.

Reads `.scratch/video/manifest.json` (written by `demo_narration.py`) and
`.scratch/video/recording.json` (written by the recorder), then joins every
segment in a single `concat` filtergraph and encodes once.

Why one pass
------------
The previous cut muxed each scene to its own MP4, then concatenated the files.
Each mux applied `-t <fixed length>` and `-shortest`, so a scene whose picture
ran slightly short could clip the tail of its own audio, and every boundary
between files was a chance for an AAC frame to be dropped. Timing came from a
hand-written `plan` number rather than from the voice, which is what produced
multi-second silent gaps between scenes.

The rules this file now follows:

  * the voice is the clock — a scene is exactly `audio + 0.30 + 0.65` seconds;
  * speech is never trimmed to fit a picture; the picture is cloned or cut
    instead (`tpad` / `trim`);
  * every stream is normalised before the join (1920x1080, 30fps, yuv420p,
    setsar=1 / 48kHz, stereo, fltp), so `concat` cannot splice mismatched
    streams;
  * no `-shortest` anywhere.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import demo_narration as media  # noqa: E402
import demo_storyboard as storyboard  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORK = ROOT / ".scratch" / "video"
CLIPS = WORK / "clips"
AUDIO = WORK / "audio"
DEMO = ROOT / "demo"
FINAL = DEMO / "RippleGraph-Demo-2min.mp4"
CAPTIONS = DEMO / "captions.srt"

WIDTH, HEIGHT, FPS = storyboard.WIDTH, storyboard.HEIGHT, storyboard.FPS


def load(name: str) -> dict:
    path = WORK / name
    if not path.is_file():
        raise SystemExit(f"Missing {path}. Run the previous stage first.")
    return json.loads(path.read_text(encoding="utf-8"))


def ff(*args: str) -> None:
    completed = media.run([media.ffmpeg(), "-y", "-hide_banner", "-loglevel", "error", *args])
    if completed.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {' '.join(args)}\n{completed.stderr[-3000:]}")


def video_duration(path: pathlib.Path) -> float:
    return float(media.stream_info(path).get("duration") or 0.0)


def build_segments(manifest: dict, recording: dict) -> list[dict]:
    """One entry per on-screen segment, intro through outro."""
    by_id = {item["id"]: item for item in recording["recorded"]}
    segments = []

    def add(seg: dict) -> None:
        if seg["id"] not in by_id:
            raise SystemExit(f"Missing recording for {seg['id']}")
        segments.append(seg)

    intro = manifest["intro"]
    add(
        {
            "id": "00-intro",
            "kind": "intro",
            "video": pathlib.Path(by_id["00-intro"]["video"]),
            "target": float(intro["duration"]),
            "audio": None,
        }
    )

    for scene in manifest["scenes"]:
        clean = AUDIO / scene["audioFile"]
        if not clean.is_file():
            raise SystemExit(f"Missing narration {clean}")
        add(
            {
                "id": scene["id"],
                "kind": "scene",
                "video": pathlib.Path(by_id[scene["id"]]["video"]),
                "target": float(scene["targetDuration"]),
                "audio": clean,
                "audioDuration": float(scene["audioDuration"]),
            }
        )

    outro = manifest["outro"]
    clean = AUDIO / outro["audioFile"]
    if not clean.is_file():
        raise SystemExit(f"Missing narration {clean}")
    add(
        {
            "id": "outro",
            "kind": "outro",
            "video": pathlib.Path(by_id["outro"]["video"]),
            "target": float(outro["targetDuration"]),
            "audio": clean,
            "audioDuration": float(outro["audioDuration"]),
        }
    )
    return segments


def lead_for(record: dict, segment: dict) -> float:
    """Seconds of pre-content picture to skip.

    App scenes record their own lead-in (page load, scenario switch). Title cards
    are recorded for exactly their target length, so any excess is lead-in.
    """
    if segment["kind"] == "scene":
        return max(0.0, float(record.get("lead") or 0.0))
    source = video_duration(segment["video"])
    return max(0.0, source - segment["target"])


def srt_time(seconds: float) -> str:
    total = max(0.0, seconds)
    hours = int(total // 3600)
    minutes = int((total % 3600) // 60)
    remainder = total % 60
    whole = int(remainder)
    millis = int(round((remainder - whole) * 1000))
    if millis == 1000:
        whole += 1
        millis = 0
    return f"{hours:02d}:{minutes:02d}:{whole:02d},{millis:03d}"


def write_captions(manifest: dict, segments: list[dict]) -> tuple[int, list[tuple[float, float, str]]]:
    """Cue times from the exact cumulative target durations.

    `caption["at"]` already includes the 0.30s lead-in, so a cue lands when the
    word is heard rather than when the scene begins.
    """
    cues: list[tuple[float, float, str]] = []
    cursor = 0.0
    for segment in segments:
        if segment["id"] == "00-intro":
            cursor += segment["target"]
            continue
        source = manifest["outro"] if segment["id"] == "outro" else next(
            scene for scene in manifest["scenes"] if scene["id"] == segment["id"]
        )
        for caption in source.get("captions", []):
            start = cursor + caption["at"]
            end = cursor + caption.get("until", caption["at"] + 2)
            cues.append((start, min(end, cursor + segment["target"] - 0.05), caption["text"]))
        cursor += segment["target"]

    lines = []
    for index, (start, end, text) in enumerate(cues, 1):
        lines.append(str(index))
        lines.append(f"{srt_time(start)} --> {srt_time(end)}")
        lines.append(text)
        lines.append("")
    CAPTIONS.write_text("\n".join(lines), encoding="utf-8")
    return len(cues), cues


def main() -> int:
    manifest = load("manifest.json")
    recording = load("recording.json")
    if recording.get("problems"):
        print("Recording reported problems:", file=sys.stderr)
        for problem in recording["problems"]:
            print("  - " + problem, file=sys.stderr)
        return 1

    segments = build_segments(manifest, recording)
    total_target = round(sum(segment["target"] for segment in segments), 3)
    if total_target >= 120.0:
        print(f"Total {total_target:.2f}s is over the 120s cap", file=sys.stderr)
        return 1

    # Short scenes cannot carry their beat list; catch that before encoding.
    for segment in segments:
        if segment["kind"] != "scene":
            continue
        if segment["audioDuration"] + storyboard.PAD < 2.0:
            print(f"{segment['id']}: too short to show anything", file=sys.stderr)
            return 1

    args: list[str] = []
    # All video inputs first, then all audio inputs. The filtergraph addresses
    # audio as `[len(segments) + n:a]`, so the two orders must agree — mixing
    # them makes ffmpeg resolve `:a` against a video-only input and fail.
    for segment in segments:
        args += ["-i", str(segment["video"])]

    video_inputs = len(segments)
    audio_index = video_inputs
    for segment in segments:
        if segment["audio"] is not None:
            args += ["-i", str(segment["audio"])]
            segment["audioIndex"] = audio_index
            audio_index += 1

    # Rebuild the graph now that audio indices are known.
    chains: list[str] = []
    labels: list[str] = []
    by_id = {item["id"]: item for item in recording["recorded"]}
    for index, segment in enumerate(segments):
        target = segment["target"]
        lead = lead_for(by_id[segment["id"]], segment)
        chains.append(
            f"[{index}:v]"
            f"trim=start={lead:.3f},setpts=PTS-STARTPTS,"
            f"scale={WIDTH}:{HEIGHT},setsar=1,fps={FPS},format=yuv420p,"
            f"tpad=stop_mode=clone:stop_duration={target:.3f},"
            f"trim=duration={target:.3f},setpts=PTS-STARTPTS[v{index}]"
        )
        if segment["audio"] is None:
            chains.append(
                f"anullsrc=channel_layout=stereo:sample_rate={media.SAMPLE_RATE},"
                f"atrim=duration={target:.3f},asetpts=PTS-STARTPTS,"
                f"aformat=sample_fmts=fltp:sample_rates={media.SAMPLE_RATE}:channel_layouts=stereo"
                f"[a{index}]"
            )
        else:
            chains.append(
                f"[{segment['audioIndex']}:a]"
                f"adelay={int(storyboard.LEAD * 1000)}|{int(storyboard.LEAD * 1000)},"
                f"apad=pad_dur={storyboard.TRAIL},"
                f"atrim=duration={target:.3f},asetpts=PTS-STARTPTS,"
                f"aresample={media.SAMPLE_RATE},"
                f"aformat=sample_fmts=fltp:sample_rates={media.SAMPLE_RATE}:channel_layouts=stereo"
                f"[a{index}]"
            )
        labels.append(f"[v{index}][a{index}]")

    chains.append(f"{''.join(labels)}concat=n={len(segments)}:v=1:a=1[outv][outa]")

    DEMO.mkdir(parents=True, exist_ok=True)
    ff(
        *args,
        "-filter_complex", ";".join(chains),
        "-map", "[outv]", "-map", "[outa]",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
        "-c:a", "aac", "-b:a", "192k", "-ar", str(media.SAMPLE_RATE), "-ac", "2",
        "-movflags", "+faststart",
        str(FINAL),
    )

    cues, cue_list = write_captions(manifest, segments)
    information = media.stream_info(FINAL)
    size_mb = FINAL.stat().st_size / 1024 / 1024

    print(f"\n  {FINAL.relative_to(ROOT)}")
    print(f"  {information.get('width')}x{information.get('height')}  {information.get('fps')} fps")
    print(f"  duration {information['duration']:.3f}s  (sum of targets {total_target:.3f}s)")
    print(f"  streams: video={information['video']} audio={information['audio']}")
    print(f"  size {size_mb:.2f} MB")
    print(f"  {CAPTIONS.relative_to(ROOT)}: {cues} cues")

    boundaries = []
    cursor = 0.0
    for segment in segments:
        boundaries.append((segment["id"], cursor, cursor + segment["target"]))
        cursor += segment["target"]
    print("\n  segment boundaries:")
    for name, start, end in boundaries:
        print(f"    {name:<9} {start:7.2f} -> {end:7.2f}  ({end - start:.2f}s)")

    failures = []
    if not information["video"]:
        failures.append("no video stream")
    if not information["audio"]:
        failures.append("no audio stream")
    if (information.get("width"), information.get("height")) != (WIDTH, HEIGHT):
        failures.append(f"resolution is {information.get('width')}x{information.get('height')}")
    if information["duration"] >= 120:
        failures.append(f"duration {information['duration']:.2f}s is not under 120s")
    if cues == 0:
        failures.append("captions.srt is empty")
    if abs(information["duration"] - total_target) > 0.10:
        failures.append(
            f"encoded duration {information['duration']:.2f}s != planned {total_target:.2f}s"
        )

    if failures:
        print("\nASSEMBLY FAILED", file=sys.stderr)
        for failure in failures:
            print("  - " + failure, file=sys.stderr)
        return 1

    (WORK / "segments.json").write_text(
        json.dumps(
            [{"id": n, "start": s, "end": e} for n, s, e in boundaries],
            indent=2,
        ),
        encoding="utf-8",
    )
    print("\nASSEMBLY OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
