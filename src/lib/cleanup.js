import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { rawInfoJsonCache, extractVideoId } from './cache';

// 마지막 클린업 실행 타임스탬프 (불필요한 디스크 I/O 방지용 5분 쓰로틀링)
let lastCleanupTime = 0;
const CLEANUP_THROTTLE_MS = 5 * 60 * 1000;
let initializedTempDir = null;

/**
 * 임시 디렉토리 경로를 반환하고 최초 1회 생성합니다.
 * - Docker 환경에서는 overlayfs를 우회하는 전용 네이티브 볼륨(/app/tmp)을 사용하여
 *   단편 영상은 Linux Page Cache(RAM) 속도로 처리하고, 수 GB의 장편 1080p 영상도 ENOSPC 없이 병합합니다.
 */
export function ensureTempDir() {
  if (initializedTempDir) return initializedTempDir;

  const envDir = process.env.TMP_DOWNLOAD_DIR;
  const tempDir = envDir
    ? path.resolve(/*turbopackIgnore: true*/ envDir)
    : path.join(/*turbopackIgnore: true*/ process.cwd(), 'tmp');
  if (!fs.existsSync(/*turbopackIgnore: true*/ tempDir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ tempDir, { recursive: true });
  }
  initializedTempDir = tempDir;
  return tempDir;
}

/**
 * 충돌 없는 고유 임시 파일 경로를 생성합니다. (UUID + 타임스탬프 조합)
 *
 * @param {'mp3'|'mp4'|'info.json'} ext - 파일 확장자
 * @returns {string} 생성된 임시 파일 절대 경로
 */
export function createUniqueTempPath(ext) {
  const tempDir = ensureTempDir();
  const allowedExts = new Set(['mp3', 'mp4', 'info.json']);
  const safeExt = allowedExts.has(ext) ? ext : 'mp3';
  const uniqueId = `${Date.now()}-${crypto.randomUUID()}`;
  return path.join(/*turbopackIgnore: true*/ tempDir, `${uniqueId}.${safeExt}`);
}

/**
 * /api/info 단계에서 캐싱해 둔 경량 info_dict가 있다면 임시 .info.json 파일로 기록하고 경로를 반환합니다.
 * - 기록 도중 디스크 오류 발생 시 생성된 0바이트 잔여 파일을 즉시 삭제합니다.
 *
 * @param {string} url
 * @returns {Promise<string|null>}
 */
export async function prepareCachedInfoJsonFile(url) {
  const videoId = extractVideoId(url);
  if (!videoId) return null;

  const cachedInfo = rawInfoJsonCache.get(videoId);
  if (!cachedInfo) return null;

  const infoPath = createUniqueTempPath('info.json');
  try {
    await fs.promises.writeFile(
      /*turbopackIgnore: true*/ infoPath,
      JSON.stringify(cachedInfo),
      'utf8'
    );
    return infoPath;
  } catch (err) {
    console.warn('[cleanup] Failed to write cached info.json:', err.message);
    await removeTempFileArtifacts(infoPath);
    return null;
  }
}

/**
 * 지정된 임시 파일 및 yt-dlp/ffmpeg가 생성하는 모든 파생 중간 파일을 접두사(stem) 기반으로 전수 삭제합니다.
 * - 대상 포함: <stem>.mp4, <stem>.temp.mp4, <stem>.f399.mp4, <stem>.f140-27.m4a, <stem>.part, <stem>.ytdl 등
 *
 * @param {string|null|undefined} tempPath
 */
export async function removeTempFileArtifacts(tempPath) {
  if (!tempPath) return;

  const dir = path.dirname(/*turbopackIgnore: true*/ tempPath);
  const baseName = path.basename(tempPath);
  const stem = baseName.replace(/\.(mp3|mp4|info\.json)$/i, '');

  // 고유 타임스탬프-UUID 접두사(최소 20자 이상)인 경우 디렉토리 내 동일 stem 파생 파일 전체 삭제
  if (stem && stem.length >= 20) {
    try {
      const files = await fs.promises.readdir(/*turbopackIgnore: true*/ dir);
      const matched = files.filter((f) => f === baseName || f.startsWith(`${stem}.`));
      await Promise.allSettled(
        matched.map(async (file) => {
          const fullPath = path.join(/*turbopackIgnore: true*/ dir, file);
          try {
            await fs.promises.unlink(/*turbopackIgnore: true*/ fullPath);
          } catch (err) {
            if (err.code !== 'ENOENT') {
              console.error(`[cleanup] Failed to delete temp artifact ${fullPath}:`, err);
            }
          }
        })
      );
      return;
    } catch {}
  }

  // 폴백: 기본 후보군 직접 삭제
  const candidates = [tempPath, `${tempPath}.part`, `${tempPath}.ytdl`];
  await Promise.allSettled(
    candidates.map(async (filePath) => {
      try {
        await fs.promises.unlink(/*turbopackIgnore: true*/ filePath);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.error(`[cleanup] Failed to delete temp file ${filePath}:`, err);
        }
      }
    })
  );
}

/**
 * 오래된 임시 다운로드 파일을 삭제합니다. (기본 20분 이상 경과한 고아 파일 정리)
 *
 * @param {{ force?: boolean, maxAgeMs?: number }} [options]
 */
export async function cleanupOldTempFiles(options = {}) {
  const now = Date.now();
  if (!options.force && now - lastCleanupTime < CLEANUP_THROTTLE_MS) {
    return;
  }
  lastCleanupTime = now;

  const tempDir = ensureTempDir();
  const maxAgeMs = options.maxAgeMs ?? 20 * 60 * 1000;

  try {
    const files = await fs.promises.readdir(/*turbopackIgnore: true*/ tempDir);
    await Promise.allSettled(
      files.map(async (file) => {
        const filePath = path.join(/*turbopackIgnore: true*/ tempDir, file);
        try {
          const stats = await fs.promises.stat(/*turbopackIgnore: true*/ filePath);
          if (stats.isFile() && now - stats.mtimeMs > maxAgeMs) {
            await fs.promises.unlink(/*turbopackIgnore: true*/ filePath);
            console.log(`[cleanup] Deleted old temp file: ${file}`);
          }
        } catch (fileErr) {
          if (fileErr.code !== 'ENOENT') {
            console.error(`[cleanup] Failed to check/delete file ${file}:`, fileErr);
          }
        }
      })
    );
  } catch (err) {
    console.error('[cleanup] Failed to clean up old temp files:', err);
  }
}

/**
 * 임시 파일을 고속 256KB Pull 기반 Web ReadableStream으로 감싸 NextResponse로 반환하며,
 * 스트림 완료, 에러, 또는 클라이언트 연결 중단(cancel/abort) 시 즉시 파일을 삭제합니다.
 *
 * @param {string} tempPath - 스트리밍할 임시 파일 경로
 * @param {{ contentType: string, filename: string, signal?: AbortSignal }} options
 * @returns {Promise<{ response: NextResponse, size: number }>}
 */
export async function createStreamingFileResponse(tempPath, { contentType, filename, signal }) {
  const stat = await fs.promises.stat(/*turbopackIgnore: true*/ tempPath);
  const fileHandle = await fs.promises.open(/*turbopackIgnore: true*/ tempPath, 'r');

  let cleanedUp = false;
  const cleanupOnce = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await fileHandle.close();
    } catch {}
    await removeTempFileArtifacts(tempPath);
  };

  if (signal) {
    if (signal.aborted) {
      await cleanupOnce();
    } else {
      signal.addEventListener(
        'abort',
        () => {
          cleanupOnce();
        },
        { once: true }
      );
    }
  }

  const CHUNK_SIZE = 256 * 1024;
  const reusableBuffer = Buffer.allocUnsafe(CHUNK_SIZE);

  const webStream = new ReadableStream({
    async pull(controller) {
      if (cleanedUp) {
        try {
          controller.close();
        } catch {}
        return;
      }
      try {
        const { bytesRead } = await fileHandle.read(reusableBuffer, 0, CHUNK_SIZE, null);
        if (bytesRead === 0) {
          await cleanupOnce();
          controller.close();
        } else {
          const chunkCopy = new Uint8Array(bytesRead);
          chunkCopy.set(reusableBuffer.subarray(0, bytesRead));
          controller.enqueue(chunkCopy);
        }
      } catch (err) {
        await cleanupOnce();
        try {
          controller.error(err);
        } catch {}
      }
    },
    async cancel() {
      await cleanupOnce();
    },
  });

  const safeFilename = filename.replace(/["\r\n]/g, '_');
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Content-Disposition', `attachment; filename="${safeFilename}"`);
  headers.set('Content-Length', stat.size.toString());
  headers.set('Cache-Control', 'no-store');

  return {
    response: new NextResponse(webStream, { headers }),
    size: stat.size,
  };
}

/**
 * yt-dlp 실행 에러를 분석하여 사용자 친화적인 메시지와 HTTP 상태 코드를 반환합니다.
 *
 * @param {Error} error
 * @param {string} [defaultMessage='Failed to download']
 * @returns {{ errorMessage: string, statusCode: number }}
 */
export function classifyDownloadError(error, defaultMessage = 'Failed to download') {
  const errStr = error?.message || '';

  if (error?.name === 'AbortError' || errStr.includes('aborted')) {
    return {
      errorMessage: '다운로드 요청이 취소되었습니다.',
      statusCode: 499,
    };
  }
  if (errStr.includes('No space left on device') || errStr.includes('ENOSPC')) {
    return {
      errorMessage: '서버 임시 저장 공간이 부족하여 병합에 실패했습니다. 잠시 후 다시 시도해주세요.',
      statusCode: 507,
    };
  }
  if (errStr.includes('blocked due to the claimed content')) {
    return {
      errorMessage: '이 영상은 저작권 침해 주장(Netflix 등)으로 인해 차단되어 다운로드할 수 없습니다.',
      statusCode: 403,
    };
  }
  if (errStr.includes('Video unavailable') || errStr.includes('not available in your country')) {
    return {
      errorMessage: '이 영상은 지역 제한(국가 제한) 또는 비활성화로 인해 다운로드할 수 없습니다.',
      statusCode: 403,
    };
  }
  if (errStr.includes('Private video')) {
    return {
      errorMessage: '이 영상은 비공개 동영상이라 다운로드할 수 없습니다.',
      statusCode: 403,
    };
  }
  if (errStr.includes('Join this channel to get access') || errStr.includes('members-only')) {
    return {
      errorMessage: '이 영상은 멤버십 전용 동영상이라 다운로드할 수 없습니다.',
      statusCode: 403,
    };
  }
  if (errStr.includes('HTTP Error 429') || errStr.includes('Too Many Requests')) {
    return {
      errorMessage: '유튜브 요청 한도(Rate Limit)를 초과했습니다. 잠시 후 다시 시도해주세요.',
      statusCode: 429,
    };
  }
  if (errStr.includes('HTTP Error 403') || errStr.includes('403: Forbidden')) {
    return {
      errorMessage: '유튜브 스트림 접근이 일시적으로 제한되었습니다 (HTTP 403). 잠시 후 다시 시도해주세요.',
      statusCode: 403,
    };
  }

  return {
    errorMessage: defaultMessage,
    statusCode: 500,
  };
}
