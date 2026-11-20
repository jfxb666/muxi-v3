# Local ASR runtime

MUXI uses `whisper.cpp` locally for speech-to-text. No cloud ASR API is called and no per-minute fee is incurred.

## Setup

```powershell
npm run setup:whisper
```

The script downloads and verifies:

- `whisper.cpp` Windows x64 build `b5454` (`whisper-cli.exe 1.9.5`)
- `ggml-base.bin` multilingual Whisper model

Model SHA-256:

```text
60ED5BC3DD14EEA856493D334349B405782DDCAF0028D4B5DF4088345FBA2EFE
```

You can override the lookup paths:

```text
MUXI_WHISPER_ROOT
MUXI_WHISPER_PATH
MUXI_WHISPER_MODEL_PATH
```

## Distribution

`electron-builder` copies the CLI and `ggml-base.bin` to the installed app's `resources/whisper` directory. The large binary/model files are intentionally ignored by Git; run `npm run setup:whisper` before packaging on a new machine.

## Licenses

- `whisper.cpp`: MIT
- OpenAI Whisper model weights: MIT at the upstream source; verify upstream terms before commercial redistribution.
