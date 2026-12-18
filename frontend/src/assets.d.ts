declare module "*.css";
declare const __PUBLIC_MEDIA_BASE__: string;
declare const __APP_RELEASE__: { version: string; changes: string[] };
declare module "*.css?inline" {
  const css: string;
  export default css;
}
