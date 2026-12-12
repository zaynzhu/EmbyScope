import manifest from '../package.json' with { type: 'json' }

export const APP_VERSION = manifest.version
export const USER_AGENT = `EmbyScope/${APP_VERSION}`
