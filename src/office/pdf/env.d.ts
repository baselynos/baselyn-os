// Vite: a worker built as its own chunk, handed back as its URL (pdf.js's worker is loaded this way so it is served as .js).
declare module "*?worker&url" { const href: string; export default href; }
