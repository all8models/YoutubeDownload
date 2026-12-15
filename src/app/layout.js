import "./globals.css";

export const metadata = {
  title: "YouTube to MP3 / MP4 Downloader",
  description:
    "High-speed YouTube video, playlist, channel, and Shorts MP3/MP4 downloader with Zero-Disk & Zero-Buffer streaming",
};

/**
 * 루트 레이아웃 컴포넌트
 * - 외부 Google Fonts 빌드 타임 네트워크 의존성을 제거하여 오프라인/폐쇄망 환경에서도 즉시 빌드 가능하도록 구성
 * - YouTube 썸네일 CDN(i.ytimg.com) 사전 연결(preconnect)로 이미지 TLS 핸드셰이크 지연 제거
 */
export default function RootLayout({ children }) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://i.ytimg.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://i.ytimg.com" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('theme') || 'system';
                  if (theme === 'system') {
                    var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
                    if (darkQuery.matches) {
                      document.documentElement.classList.add('dark-theme');
                    } else {
                      document.documentElement.classList.add('light-theme');
                    }
                  } else if (theme === 'dark') {
                    document.documentElement.classList.add('dark-theme');
                  } else {
                    document.documentElement.classList.add('light-theme');
                  }
                } catch (e) {}
              })()
            `,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
