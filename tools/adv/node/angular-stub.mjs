// Minimal stand-ins for the Angular symbols that the web app's release and i18n modules import at module level,
// so tools/adv/node/advice-texts.ts can run the app's own advice code under Node (bundled with esbuild).
// Only decorators and DI tokens are touched at import time; nothing here is called by the advice logic.
export const Injectable = () => (target) => target;
export const DOCUMENT = Symbol('DOCUMENT');
export const inject = () => {
  throw new Error('Angular DI is not available in tools/adv');
};
export const signal = (value) => {
  const read = () => value;
  read.set = (next) => (value = next);
  read.asReadonly = () => read;
  return read;
};
export const Inject = () => () => undefined;
export class InjectionToken {
  constructor(description, options) {
    this.description = description;
    this.factory = options?.factory;
  }
}
