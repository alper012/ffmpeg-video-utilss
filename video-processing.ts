import ffmpeg from "fluent-ffmpeg";
import { promises as fs } from "fs";
import path from "path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";

// Configuration & Initialization

const UPLOAD_DIR =
  process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads");
const TEMP_DIR = path.join(process.cwd(), "temp");

/*
  Initialize FFmpeg path once at module load.
  We prefer the installer package but fallback to system path if needed.
 */
const initFFmpeg = () => {
  try {
    if (ffmpegInstaller?.path) {
      ffmpeg.setFfmpegPath(ffmpegInstaller.path);
    } else {
      // Fallback for systems where ffmpeg is in global PATH
      console.warn("FFmpeg installer not found, relying on system PATH.");
    }
  } catch (err) {
    console.error("Failed to set FFmpeg path:", err);
  }
};

// Run immediately
initFFmpeg();

// helpers

/*
  Wrapper to promisify FFmpeg commands and avoid callback hell.
 Handles the standard event listeners for end/error.
 */
const runCommand = (
  command: ffmpeg.FfmpegCommand,
  savePath?: string,
): Promise<void> => {
  return new Promise((resolve, reject) => {
    command
      .on("end", () => resolve())
      .on("error", (err) =>
        reject(new Error(`FFmpeg processing failed: ${err.message}`)),
      );

    if (savePath) {
      command.save(savePath);
    } else {
      command.run();
    }
  });
};

/*
 * Safely deletes a file without throwing if it doesn't exist.
 */
const safeUnlink = async (filePath: string) => {
  await fs.unlink(filePath).catch(() => null); // Swallow error if file missing
};

// Exported Utilities

export async function ensureDirectories() {
  await Promise.all([
    fs.mkdir(TEMP_DIR, { recursive: true }),
    fs.mkdir(UPLOAD_DIR, { recursive: true }),
  ]);
}

export async function removeAudio(
  inputPath: string,
  outputPath: string,
): Promise<void> {
  const cmd = ffmpeg(inputPath).outputOptions(["-an", "-c:v copy"]);
  return runCommand(cmd, outputPath);
}

export async function splitVideoFast(
  inputPath: string,
  segmentDuration: number = 300,
  outputDir: string,
): Promise<string[]> {
  const outputPattern = path.join(outputDir, "part_%03d.mp4");

  // Use generic run since we are using a custom output pattern. not a single save file
  await new Promise<void>((resolve, reject) => {
    ffmpeg(inputPath)
      .outputOptions([
        "-c copy",
        "-f segment",
        `-segment_time ${segmentDuration}`,
        "-reset_timestamps 1",
        "-avoid_negative_ts make_zero",
      ])
      .output(outputPattern)
      .on("end", () => resolve())
      .on("error", reject)
      .run();
  });

  // Verify and return generated files
  const files = await fs.readdir(outputDir);
  return files
    .filter((f) => f.startsWith("part_") && f.endsWith(".mp4"))
    .sort()
    .map((f) => path.join(outputDir, f));
}

export async function processVideo(
  inputPath: string,
  outputPath: string,
  customerName: string,
): Promise<void> {
  // Sanitize input to prevent FFmpeg command injection or escaping issues
  const safeText = customerName.replace(/:/g, "\\:").replace(/'/g, "\\'");

  // Complex filter for centered text with box background
  const filters = [
    `drawtext=text='${safeText}':fontsize=24:fontcolor=white:x=(w-text_w)/2:y=h-th-30:box=1:boxcolor=black@0.5:boxborderw=5`,
  ];

  const cmd = ffmpeg(inputPath)
    .outputOptions(["-an", "-c:v libx264", "-preset medium", "-crf 29"])
    .videoFilters(filters);

  return runCommand(cmd, outputPath);
}

export async function mergeVideoParts(
  videoPaths: string[],
  outputPath: string,
): Promise<string> {
  if (!videoPaths.length) throw new Error("No video parts provided for merge.");
  if (videoPaths.length === 1) {
    await fs.copyFile(videoPaths[0], outputPath);
    return outputPath;
  }

  const concatListPath = path.join(
    path.dirname(outputPath),
    `concat_${Date.now()}.txt`,
  );

  try {
    // FFmpeg concat demuxer format requires sanitized paths
    const fileContent = videoPaths
      .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
      .join("\n");

    await fs.writeFile(concatListPath, fileContent);

    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input(concatListPath)
        .inputOptions(["-f concat", "-safe 0"])
        .outputOptions("-c copy")
        .save(outputPath)
        .on("end", () => resolve())
        .on("error", reject);
    });

    return outputPath;
  } finally {
    // Clean up list file regardless of success/failure
    await safeUnlink(concatListPath);
  }
}

export const cleanupTempFile = safeUnlink; // Export alias
export { UPLOAD_DIR, TEMP_DIR };