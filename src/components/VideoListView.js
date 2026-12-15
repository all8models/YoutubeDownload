'use client';

import { useState, useCallback, memo } from 'react';
import DownloadButton from './DownloadButton';
import {
  saveResponseStream,
  prepareDirectoryTarget,
  triggerNativeBrowserDownload,
  enqueueClientDownload,
} from '../lib/fileDownload';

/**
 * 선호 오디오 언어 선택 옵션 목록
 * - 선택한 언어 트랙(더빙/다국어)이 영상에 존재하면 우선 선택하고,
 *   없는 영상에서는 에러 없이 원본(기본) 오디오로 자동 폴백됩니다.
 */
const PREFERRED_AUDIO_OPTIONS = [
  { value: 'original', label: '원본 (기본)' },
  { value: 'ko', label: '한국어 우선' },
  { value: 'en', label: '영어 우선' },
  { value: 'ja', label: '일본어 우선' },
  { value: 'zh', label: '중국어 우선' },
  { value: 'es', label: '스페인어 우선' },
  { value: 'fr', label: '프랑스어 우선' },
  { value: 'de', label: '독일어 우선' },
  { value: 'pt', label: '포르투갈어 우선' },
  { value: 'ru', label: '러시아어 우선' },
  { value: 'hi', label: '힌디어 우선' },
  { value: 'id', label: '인도네시아어 우선' },
  { value: 'vi', label: '베트남어 우선' },
  { value: 'th', label: '태국어 우선' },
];

const VALID_OPTION_VALUES = new Set(PREFERRED_AUDIO_OPTIONS.map((opt) => opt.value));
const AUDIO_LANG_STORAGE_KEY = 'preferredAudioLang';

/**
 * 일시적 네트워크/Keep-Alive 소켓 끊김(TypeError: Failed to fetch) 시 자동 재시도하는 fetch 래퍼
 */
async function fetchWithRetry(url, options = {}, retries = 1) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const t0 = performance.now();
    try {
      return await fetch(url, { cache: 'no-store', ...options });
    } catch (err) {
      lastError = err;
      // 유휴 Keep-Alive 소켓 끊김(즉시 실패, <2.5초)일 때만 자동 재시도하고 장시간 실행 실패는 중복 실행 방지
      if (attempt < retries && performance.now() - t0 < 2500) {
        await new Promise((r) => setTimeout(r, 300));
      } else {
        break;
      }
    }
  }
  throw lastError;
}

/**
 * 초(seconds) 단위의 재생 시간을 "M:SS" 또는 "H:MM:SS" 형식으로 변환합니다.
 */
function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');

  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${s}`;
  }
  return `${m}:${s}`;
}

/**
 * 개별 영상 카드 컴포넌트 (React.memo 적용)
 * - 다른 영상의 다운로드 진행률(%)이 갱신될 때 나머지 19개 카드의 불필요한 리렌더링을 원천 차단합니다.
 */
const VideoCardItem = memo(function VideoCardItem({
  video,
  isShortsList,
  audioLang,
  mp3Task,
  mp4720Task,
  mp41080Task,
  onDownload,
}) {
  const isRestricted = video.accessible === false;

  const handleThumbError = (e) => {
    if (video.thumbnailFallback && e.currentTarget.src !== video.thumbnailFallback) {
      e.currentTarget.src = video.thumbnailFallback;
    }
  };

  return (
    <div
      className={`playlist-video-item video-card-surface ${
        isShortsList ? 'shorts-card-surface' : ''
      } ${isRestricted ? 'restricted-item' : ''}`}
    >
      <div className={isShortsList ? 'shorts-thumbnail-wrapper' : 'playlist-thumbnail-wrapper'}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className={isShortsList ? 'shorts-thumbnail' : 'playlist-thumbnail'}
          src={video.thumbnail}
          alt={video.title}
          loading="lazy"
          decoding="async"
          onError={handleThumbError}
        />

        {isRestricted && (
          <div className="thumbnail-restricted-overlay" title="멤버십 전용 또는 비공개 콘텐츠">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="white"
              strokeWidth="2"
            >
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
        )}
      </div>

      <div className="playlist-video-info">
        <h3 className="playlist-video-title">
          {video.title}
          {isRestricted && <span className="restricted-badge">다운로드 불가</span>}
        </h3>

        {video.duration && !isRestricted && (
          <p className="playlist-video-duration">{formatDuration(video.duration)}</p>
        )}

        <div className="playlist-download-buttons">
          <DownloadButton
            onClick={() => onDownload(video.url, video.title, 'mp3', 720, audioLang)}
            isQueued={mp3Task?.phase === 'queued'}
            isLoading={mp3Task?.phase === 'loading'}
            isCompleted={mp3Task?.phase === 'done'}
            statusText={mp3Task?.text}
            disabled={isRestricted}
            label="MP3"
          />
          <DownloadButton
            onClick={() => onDownload(video.url, video.title, 'mp4', 720, audioLang)}
            isQueued={mp4720Task?.phase === 'queued'}
            isLoading={mp4720Task?.phase === 'loading'}
            isCompleted={mp4720Task?.phase === 'done'}
            statusText={mp4720Task?.text}
            disabled={isRestricted}
            label="720p"
          />
          <DownloadButton
            onClick={() => onDownload(video.url, video.title, 'mp4', 1080, audioLang)}
            isQueued={mp41080Task?.phase === 'queued'}
            isLoading={mp41080Task?.phase === 'loading'}
            isCompleted={mp41080Task?.phase === 'done'}
            statusText={mp41080Task?.text}
            disabled={isRestricted}
            label="1080p"
          />
        </div>
      </div>
    </div>
  );
});

/**
 * 범용 비디오 목록 뷰 컴포넌트 (VideoListView)
 */
export default function VideoListView({
  title,
  count,
  videos,
  listType = 'video',
  availableAudioLanguages = [],
  downloadDirHandle,
}) {
  // 단일 상태 맵으로 대기/진행률/완료 상태를 통합 관리
  // 키 구조: `${videoUrl}-${type}-${quality}-${selectedAudioLang}` (언어 변경 시 독립 다운로드 허용)
  const [taskMap, setTaskMap] = useState({});
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [audioLang, setAudioLang] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem(AUDIO_LANG_STORAGE_KEY);
        if (saved && VALID_OPTION_VALUES.has(saved)) {
          return saved;
        }
      } catch {
        // 스토리지 접근 제한 환경에서는 기본값('original') 사용
      }
    }
    return 'original';
  });

  const ITEMS_PER_PAGE = 20;

  const handleAudioLangChange = (e) => {
    const nextLang = VALID_OPTION_VALUES.has(e.target.value) ? e.target.value : 'original';
    setAudioLang(nextLang);
    try {
      localStorage.setItem(AUDIO_LANG_STORAGE_KEY, nextLang);
    } catch {
      // 스토리지 쓰기 제한 시 메모리 상태만 유지
    }
  };

  const updateTask = useCallback((key, nextValue) => {
    setTaskMap((prev) => {
      const curr = prev[key];
      if (
        curr &&
        nextValue &&
        curr.phase === nextValue.phase &&
        curr.text === nextValue.text
      ) {
        return prev;
      }
      if (!nextValue) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: nextValue };
    });
  }, []);

  const downloadVideo = useCallback(
    async (videoUrl, videoTitle, type, quality = 720, selectedLang = 'original') => {
      const effectiveLang = VALID_OPTION_VALUES.has(selectedLang) ? selectedLang : 'original';
      const loadKey = `${videoUrl}-${type}-${quality}-${effectiveLang}`;
      setError('');

      const langQuery =
        effectiveLang !== 'original' ? `&audio_lang=${encodeURIComponent(effectiveLang)}` : '';
      const endpoint =
        type === 'mp3'
          ? `/api/download?url=${encodeURIComponent(videoUrl)}&format_id=bestaudio${langQuery}`
          : `/api/download/mp4?url=${encodeURIComponent(videoUrl)}&quality=${quality}${langQuery}`;

      const safeTitle = (videoTitle || listType).replace(/[/\\?%*:|"<>]/g, '-');
      const langSuffix = effectiveLang !== 'original' ? ` [${effectiveLang.toUpperCase()}]` : '';
      const ext = type === 'mp3' ? '.mp3' : '.mp4';
      const targetFilename = `${safeTitle}${langSuffix}${ext}`;

      try {
        // 1. 사용자 클릭 제스처 활성 시점에 폴더 권한 및 중복 파일명 선행 확정
        const { validDirHandle, finalName } = await prepareDirectoryTarget(
          targetFilename,
          downloadDirHandle
        );

        // 2. 클라이언트 동시성 제한 큐(최대 3개 병렬)에 작업 등록
        const { queued, promise } = enqueueClientDownload(
          async () => {
            updateTask(loadKey, {
              phase: 'loading',
              text: type === 'mp3' ? '스트림 연결...' : '병합중...',
            });

            let res;
            try {
              res = await fetchWithRetry(endpoint, { method: 'GET' }, 1);
            } catch (fetchErr) {
              console.warn('Fetch stream failed, triggering native browser download:', fetchErr);
              triggerNativeBrowserDownload(endpoint, targetFilename);
              updateTask(loadKey, { phase: 'done' });
              return;
            }

            if (!res.ok) {
              const data = await res.json().catch(() => ({ error: 'Download failed' }));
              throw new Error(data.error || 'Download failed');
            }

            await saveResponseStream(res, targetFilename, validDirHandle, {
              preResolvedName: finalName,
              fallbackUrl: endpoint,
              onProgress: (progressText) => {
                updateTask(loadKey, { phase: 'loading', text: progressText });
              },
            });

            updateTask(loadKey, { phase: 'done' });
          },
          () => {
            updateTask(loadKey, {
              phase: 'loading',
              text: type === 'mp3' ? '스트림 연결...' : '병합중...',
            });
          }
        );

        if (queued) {
          updateTask(loadKey, { phase: 'queued' });
        }

        await promise;
      } catch (err) {
        updateTask(loadKey, null);
        setError(err.message);
      }
    },
    [downloadDirHandle, listType, updateTask]
  );

  if (!videos || !Array.isArray(videos) || videos.length === 0) return null;

  const totalVideos = videos.length;
  const totalPages = Math.max(1, Math.ceil(totalVideos / ITEMS_PER_PAGE));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (safeCurrentPage - 1) * ITEMS_PER_PAGE;
  const currentVideos = videos.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  const isShortsList = listType === 'short';
  const multiAudioCount = Array.isArray(availableAudioLanguages)
    ? availableAudioLanguages.length
    : 0;

  const handlePageChange = (page) => {
    setCurrentPage(page);
    const viewElement = document.querySelector('.video-list-view');
    if (viewElement) {
      viewElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="video-list-view playlist-view">
      <div className="playlist-header">
        <div className="playlist-header-main">
          <h2 className="playlist-title">{title}</h2>
          <span className="playlist-count">
            {count} {listType}
            {count !== 1 ? 's' : ''}
          </span>
          {multiAudioCount > 1 && (
            <span className="multi-audio-badge" title="다국어 더빙 오디오 트랙이 포함된 영상입니다.">
              다국어 오디오 {multiAudioCount}개
            </span>
          )}
        </div>

        <div
          className="audio-lang-control"
          title="선호 언어 더빙 트랙이 있으면 우선 다운로드하고, 없으면 원본 오디오로 자동 폴백합니다."
        >
          <label htmlFor="preferred-audio-lang" className="audio-lang-label">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
            선호 오디오
          </label>
          <select
            id="preferred-audio-lang"
            className="audio-lang-select"
            value={audioLang}
            onChange={handleAudioLangChange}
          >
            {PREFERRED_AUDIO_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {audioLang !== 'original' && (
        <p className="audio-fallback-hint">
          선택한 언어 트랙이 존재하는 영상은 우선 적용되며, 해당 더빙이 없는 영상은 원본 오디오로 자동 다운로드됩니다.
        </p>
      )}

      {error && <p className="error-message">{error}</p>}

      <div className="playlist-videos">
        {currentVideos.map((video) => (
          <VideoCardItem
            key={video.id}
            video={video}
            isShortsList={isShortsList}
            audioLang={audioLang}
            mp3Task={taskMap[`${video.url}-mp3-720-${audioLang}`]}
            mp4720Task={taskMap[`${video.url}-mp4-720-${audioLang}`]}
            mp41080Task={taskMap[`${video.url}-mp4-1080-${audioLang}`]}
            onDownload={downloadVideo}
          />
        ))}
      </div>

      {totalPages > 1 && (
        <div className="pagination-container">
          <button
            className="pagination-btn"
            onClick={() => handlePageChange(1)}
            disabled={safeCurrentPage === 1}
            title="처음 페이지로"
          >
            처음으로
          </button>
          <button
            className="pagination-btn"
            onClick={() => handlePageChange(safeCurrentPage - 1)}
            disabled={safeCurrentPage === 1}
            title="이전 페이지"
          >
            이전
          </button>

          <span className="pagination-info">
            {safeCurrentPage} / {totalPages} 페이지
          </span>

          <button
            className="pagination-btn"
            onClick={() => handlePageChange(safeCurrentPage + 1)}
            disabled={safeCurrentPage === totalPages}
            title="다음 페이지"
          >
            다음
          </button>
          <button
            className="pagination-btn"
            onClick={() => handlePageChange(totalPages)}
            disabled={safeCurrentPage === totalPages}
            title="마지막 페이지로"
          >
            마지막으로
          </button>
        </div>
      )}
    </div>
  );
}
