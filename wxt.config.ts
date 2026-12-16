import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  outDir: '.output',
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';

    return {
      name: 'Babel Boson',
      short_name: 'Babel Boson',
      description:
        'Перевод веб-страниц с английского на русский: бесплатный Google Translate, локальный LM Studio, OpenAI-совместимые API и Gemini. Firefox MV3 (Zen, LibreWolf, Firefox).',
      version: '0.2.0',
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        96: 'icon/96.png',
        128: 'icon/128.png',
      },
      permissions: isFirefox
        ? ['storage', 'contextMenus', 'scripting', 'webRequest', 'webRequestBlocking']
        : ['storage', 'contextMenus', 'scripting'],
      host_permissions: [
        'https://translate.googleapis.com/*',
        'https://generativelanguage.googleapis.com/*',
        'http://127.0.0.1/*',
        'http://localhost/*',
      ],
      optional_host_permissions: ['https://*/*', 'http://*/*'],
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'babel-boson@local.dev',
                strict_min_version: '128.0',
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
