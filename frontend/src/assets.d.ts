declare module "*.css";
declare const __PUBLIC_MEDIA_BASE__: string;
declare const __APP_RELEASES__: {
  version: string;
  changes: string[];
  date?: string;
  published: boolean;
}[];
declare module "*.css?inline" {
  const css: string;
  export default css;
}
