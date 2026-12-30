// Vite asset imports: `import href from "…/file.woff2?url"` gives the file's served URL.
declare module "*?url" { const href: string; export default href; }
declare module "*?worker&inline" { const WorkerClass: new () => Worker; export default WorkerClass; }
