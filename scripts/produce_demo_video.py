"""Produce the demo film and its gallery stills in one command.

    python scripts/produce_demo_video.py            # full run
    python scripts/produce_demo_video.py --keep     # keep intermediates for inspection
    python scripts/produce_demo_video.py --skip-shots

Stages, in order, each of which fails loudly instead of producing a half-file:

  1. build        `npm run build`, so the film shows the current UI
  2. serve        `vite preview` on :4173 (reused if already up)
  3. narrate      `demo_narration.py`: TTS + measured clip lengths -> manifest.json
  4. record       `record_demo_choreography.mjs`: Playwright screencast per scene
  5. assemble     `assemble_demo_video.py`: mux, concat, captions.srt, assertions
  6. screenshots  `capture_screenshots.mjs`: the five gallery stills

The narration is synthesised first because every downstream duration comes from
the real voice track: clip lengths are `max(plan, audio_start + voice + tail)`
trimmed to the frame grid. Nothing here guesses a runtime.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"
WORK = ROOT / ".scratch" / "video"
DEMO = ROOT / "demo"
FINAL = DEMO / "RippleGraph-Demo-2min.mp4"
BASE = "http://localhost:4173/"
PORT = "4173"
MAX_SECONDS = 120.0


def step(number: int, title: str) -> None:
    print(f"\n=== {number}. {title} ===", flush=True)


def shell(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess:
    """Run a command, streaming its output, and fail the pipeline on error."""
    print(f"  $ {' '.join(args)}", flush=True)
    completed = subprocess.run(args, cwd=ROOT)
    if check and completed.returncode != 0:
        raise SystemExit(f"Stage failed ({completed.returncode}): {' '.join(args)}")
    return completed


def reachable() -> bool:
    try:
        with urllib.request.urlopen(BASE, timeout=4) as response:
            return response.status == 200
    except (urllib.error.URLError, OSError):
        return False


def build() -> None:
    step(1, "Production build")
    # npm is a .cmd shim on Windows, so route through cmd /c there.
    if sys.platform == "win32":
        shell(["cmd", "/c", "npm", "run", "build"])
    else:
        shell(["npm", "run", "build"])


def serve() -> subprocess.Popen | None:
    """Start vite preview unless something is already answering on :4173."""
    step(2, "Preview server")
    if reachable():
        print(f"  reusing server already answering on {BASE}")
        return None

    if sys.platform == "win32":
        command = ["cmd", "/c", "npx", "vite", "preview", "--port", PORT, "--strictPort"]
    else:
        command = ["npx", "vite", "preview", "--port", PORT, "--strictPort"]
    print(f"  $ {' '.join(command)}")
    server = subprocess.Popen(
        command,
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    # vite preview binds ::1 on some hosts, so probe the hostname, not 127.0.0.1.
    for _ in range(60):
        if reachable():
            print(f"  up on {BASE}")
            return server
        if server.poll() is not None:
            raise SystemExit("vite preview exited before it started serving")
        time.sleep(0.5)
    server.terminate()
    raise SystemExit(f"vite preview did not answer on {BASE} within 30s")


def narrate() -> dict:
    step(3, "Narration (measured, verified, 48kHz stereo)")
    shell([sys.executable, str(SCRIPTS / "demo_narration.py"), "narrate"])
    manifest = json.loads((WORK / "manifest.json").read_text(encoding="utf-8"))
    total = float(manifest["total"])
    if total >= MAX_SECONDS:
        raise SystemExit(f"Storyboard is {total:.2f}s, which is not under {MAX_SECONDS:.0f}s")

    # Nothing silent or clipped may reach the assembler.
    for scene in [*manifest["scenes"], manifest["outro"]]:
        levels = scene["levels"]
        if scene["audioDuration"] < 2.0:
            raise SystemExit(f"{scene['id']}: voice is only {scene['audioDuration']:.2f}s")
        if levels["mean"] <= -35 or levels["peak"] <= -15:
            raise SystemExit(f"{scene['id']}: voice is too quiet {levels}")
    return manifest


def record() -> None:
    step(4, "Record each scene")
    if sys.platform == "win32":
        shell(["cmd", "/c", "node", str(SCRIPTS / "record_demo_choreography.mjs")])
    else:
        shell(["node", str(SCRIPTS / "record_demo_choreography.mjs")])

    recording = json.loads((WORK / "recording.json").read_text(encoding="utf-8"))
    problems = recording.get("problems") or []
    if problems:
        print("\n  recorder reported problems:", file=sys.stderr)
        for problem in problems:
            print(f"    - {problem}", file=sys.stderr)
        raise SystemExit("Fix the choreography before assembling; the film would be wrong.")


def assemble() -> dict:
    step(5, "Assemble film and captions")
    shell([sys.executable, str(SCRIPTS / "assemble_demo_video.py")])

    # Re-measure rather than trusting the assembler's own print.
    sys.path.insert(0, str(SCRIPTS))
    import demo_narration as media  # noqa: E402

    info = media.stream_info(FINAL)
    if not (info["video"] and info["audio"]):
        raise SystemExit("Final file is missing a stream")
    if (info.get("width"), info.get("height")) != (1920, 1080):
        raise SystemExit(f"Final file is {info.get('width')}x{info.get('height')}, not 1920x1080")
    if info["duration"] >= MAX_SECONDS:
        raise SystemExit(f"Final file is {info['duration']:.2f}s, which is not under 120s")
    if FINAL.stat().st_size < 1_000_000:
        raise SystemExit("Final file is suspiciously small")
    return info


def verify_audio() -> None:
    step(6, "Audio continuity and quality gate")
    shell([sys.executable, str(SCRIPTS / "verify_demo_audio.py")])


def screenshots() -> None:
    step(7, "Gallery screenshots")
    if sys.platform == "win32":
        shell(["cmd", "/c", "node", str(SCRIPTS / "capture_screenshots.mjs")])
    else:
        shell(["node", str(SCRIPTS / "capture_screenshots.mjs")])


def clean() -> None:
    """Drop the intermediates. The finished artefacts live in demo/."""
    removed = 0
    for folder in ("clips", "muxed", "audio", "tts-raw"):
        target = WORK / folder
        if target.is_dir():
            shutil.rmtree(target)
            removed += 1
    print(f"\n  cleaned {removed} intermediate folder(s) under {WORK.relative_to(ROOT)}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep", action="store_true", help="keep intermediate clips and audio")
    parser.add_argument("--skip-shots", action="store_true", help="do not recapture the stills")
    parser.add_argument("--skip-build", action="store_true", help="reuse the existing dist/")
    args = parser.parse_args()

    server = None
    try:
        if not args.skip_build:
            build()
        server = serve()
        manifest = narrate()
        record()
        info = assemble()
        verify_audio()
        if not args.skip_shots:
            screenshots()
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()

    print("\n" + "=" * 62)
    print("  DEMO PRODUCED")
    print("=" * 62)
    print(f"  {FINAL.relative_to(ROOT)}")
    print(f"  {info.get('width')}x{info.get('height')}  {info.get('fps')} fps  {info['duration']:.3f}s")
    print(f"  {FINAL.stat().st_size / 1024 / 1024:.2f} MB")
    print(f"  captions: {DEMO / 'captions.srt'}")
    shots = sorted((DEMO / "screenshots").glob("*.png"))
    print(f"  screenshots: {len(shots)}")
    print(f"  scenes: {len(manifest['scenes'])}, total plan {manifest['total']:.2f}s")

    if not args.keep:
        clean()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
