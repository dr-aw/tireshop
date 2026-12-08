declare module "*.css";
declare const __PUBLIC_MEDIA_BASE__: string;
declare module "*.css?inline" {
  const css: string;
  export default css;
}
