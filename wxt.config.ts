import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  outDir: '.output',
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';

    return {
      name: 'Babel Fish',
      short_name: 'Babel Fish',
      description:
        'Потоковый перевод субтитров YouTube (EN→RU) и AI-конспект видео с таймкодами для Zen Browser.',
      version: '0.1.1',
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        96: 'icon/96.png',
        128: 'icon/128.png',
      },
      permissions: isFirefox
        ? ['storage', 'webRequest', 'webRequestBlocking']
        : ['storage'],
      host_permissions: [
        'https://www.youtube.com/*',
        'https://i.ytimg.com/*',
        'https://translate.googleapis.com/*',
        'https://openrouter.ai/*',
        'http://127.0.0.1/*',
        'http://localhost/*',
      ],
      optional_host_permissions: ['https://*/*', 'http://*/*'],
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'yt-ru-subs@local.dev',
                strict_min_version: '128.0',
                // Required by AMO since Nov 2025; ignored by older Gecko versions
                data_collection_permissions: {
                  required: ['none'],
                },
              } as Record<string, unknown>,
            },
          }
        : {}),
    };
  },
});
