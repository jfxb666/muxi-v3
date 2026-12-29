import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SynthesizeHookVoiceoverInputDto,
  SynthesizeHookVoiceoverResultDto,
} from "../../shared/duanju-ipc";
import { probeMedia, runFfmpeg } from "../media/ffmpeg";
import { loadMashupSession, resolveDataDir } from "../storage/app-store";
import { withMashupSessionTransaction } from "./mashup-clip-mutations";

/**
 * 3 秒悬念解说配音前贴引擎（TtsHookSynthesizer）：
 * - 零付费零 Key 离线优先：直接调用 Windows 原生 System.Speech.Synthesis（自动优选中文人声 Huihui/Yaoyao/Kangkang），
 *   通过临时 UTF-8 文本文件传参彻底杜绝命令注入；
 * - 随后经过 FFmpeg 广播级人声母带链（高通去闷 + 压缩器 + EBU R128 响度归一 -13 LUFS + 微淡入），
 *   输出 44.1kHz 立体声 WAV，无缝叠加在无台词高潮前贴上并自动压低原片底噪。
 */

function runPowerShellSapi(textFile: string, outRawWav: string, rateInt: number, voiceHint?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Speech",
      "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "try {",
      "  $text = [System.IO.File]::ReadAllText($env:MUXI_TTS_TEXT_FILE, [System.Text.Encoding]::UTF8).Trim()",
      "  if ([string]::IsNullOrWhiteSpace($text)) { throw 'TTS text is empty' }",
      "  $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }",
      "  $hint = $env:MUXI_TTS_VOICE_HINT",
      "  $picked = $null",
      "  if (-not [string]::IsNullOrWhiteSpace($hint)) {",
      "    $picked = $voices | Where-Object { $_.VoiceInfo.Name -like ('*' + $hint + '*') } | Select-Object -First 1",
      "  }",
      "  if (-not $picked -and ($text -match '[\\u4e00-\\u9fff]')) {",
      "    $picked = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh*' -or $_.VoiceInfo.Name -match 'Huihui|Yaoyao|Kangkang|Chinese' } | Select-Object -First 1",
      "  }",
      "  if ($picked) { $synth.SelectVoice($picked.VoiceInfo.Name) }",
      "  $rateVal = 0",
      "  [void][int]::TryParse($env:MUXI_TTS_RATE, [ref]$rateVal)",
      "  $synth.Rate = [Math]::Max(-5, [Math]::Min(6, $rateVal))",
      "  $synth.Volume = 100",
      "  $synth.SetOutputToWaveFile($env:MUXI_TTS_OUT_WAV)",
      "  $synth.Speak($text)",
      "  $synth.SetOutputToNull()",
      "} finally {",
      "  $synth.Dispose()",
      "}",
    ].join("\n");

    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      {
        windowsHide: true,
        timeout: 25_000,
        env: {
          ...process.env,
          MUXI_TTS_TEXT_FILE: textFile,
          MUXI_TTS_OUT_WAV: outRawWav,
          MUXI_TTS_RATE: String(rateInt),
          MUXI_TTS_VOICE_HINT: voiceHint ?? "",
        },
      },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(`Windows 本地语音合成失败：${(stderr || err.message).trim().slice(0, 180)}`));
        } else {
          resolve();
        }
      },
    );
  });
}

export async function synthesizeHookVoiceoverAudio(options: {
  text: string;
  outputPath: string;
  rate?: number;
  voiceHint?: string;
}): Promise<{ filePath: string; durationSec: number; engine: "windows_sapi" | "cloud_tts" }> {
  const cleanText = options.text.replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  if (cleanText.length < 2) {
    throw new Error("悬念配音台词至少需要 2 个字");
  }

  const rateRatio = Math.max(0.8, Math.min(1.5, options.rate ?? 1.15));
  // Map 0.8..1.5 to SAPI rate integer (-2..+4)
  const sapiRate = Math.round((rateRatio - 1.0) * 8);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-tts-"));
  const textFile = path.join(tempDir, "line.txt");
  const rawWav = path.join(tempDir, "raw.wav");
  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });

  try {
    fs.writeFileSync(textFile, cleanText, "utf8");
    await runPowerShellSapi(textFile, rawWav, sapiRate, options.voiceHint);

    if (!fs.existsSync(rawWav) || fs.statSync(rawWav).size < 256) {
      throw new Error("本机语音引擎未产出有效音频，请检查 Windows 语音包设置");
    }

    // Broadcast narration mastering: clean low rumble, punchy compressor, loudnorm -13 LUFS, 44.1kHz stereo WAV
    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-i",
      rawWav,
      "-af",
      "highpass=f=85,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=-13:TP=-1.0:LRA=7,afade=t=in:st=0:d=0.03,aresample=44100,aformat=channel_layouts=stereo",
      "-c:a",
      "pcm_s16le",
      options.outputPath,
    ]);

    const probe = await probeMedia(options.outputPath);
    const durationSec = Math.round(Math.max(0.3, probe.durationSec) * 100) / 100;
    return {
      filePath: options.outputPath,
      durationSec,
      engine: "windows_sapi",
    };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup
    }
  }
}

export async function generateAndAttachMashupVoiceover(
  input: SynthesizeHookVoiceoverInputDto,
  runtime: { synthesizeAudio?: typeof synthesizeHookVoiceoverAudio } = {},
): Promise<SynthesizeHookVoiceoverResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

  const outDir = path.join(resolveDataDir(), "tts_hooks");
  fs.mkdirSync(outDir, { recursive: true });
  const tempPath = path.join(outDir, `.${crypto.randomUUID()}.tmp.wav`);

  try {
    const res = await (runtime.synthesizeAudio ?? synthesizeHookVoiceoverAudio)({
      text: input.text,
      outputPath: tempPath,
      rate: input.rate,
      voiceHint: input.voiceHint,
    });

    // Read our own bytes before publication. Different audio must never overwrite a live WAV
    // (including when saving the session fails after the rename).
    const wavBuf = fs.readFileSync(tempPath);
    const hash = crypto.createHash("sha256").update(session.sessionId).update(wavBuf).digest("hex");
    const outPath = path.join(outDir, `vo_${clip.no}_${hash}.wav`);
    const { session: committed } = await withMashupSessionTransaction(
      input.sessionId,
      input.expectedRevision,
      (current) => {
        const target = current.clips.find((c) => c.no === input.clipNo);
        if (!target) throw new Error(`找不到第 ${input.clipNo} 条混剪`);
        fs.renameSync(tempPath, outPath);
        target.voiceoverFilePath = outPath;
        target.voiceoverText = input.text.trim();
        target.voiceoverVolumeDb = target.voiceoverVolumeDb ?? 0;
        target.origin = "user_edited";
      },
    );

    const audioDataUrl = `data:audio/wav;base64,${wavBuf.toString("base64")}`;

    return {
      filePath: outPath,
      durationSec: res.durationSec,
      engine: res.engine,
      text: input.text.trim(),
      audioDataUrl,
      session: committed,
    };
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Preserve the original synthesis/transaction error if cleanup is unavailable.
    }
    throw error;
  }
}
