import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

// Deployed to GitHub Pages as a project site. In CI, BASE_PATH comes from
// actions/configure-pages, so renaming the repository does not break the site.
const base = process.env.BASE_PATH || '/learn-abstract-interpretation';

export default defineConfig({
  site: 'https://yelouafi.github.io',
  base,
  trailingSlash: 'ignore',
  integrations: [mdx()],
  // Chapter 8 (procedures) was inserted later: keep the old addresses of the chapters after it working.
  redirects: {
    '/chapters/08-relational': `${base}/chapters/09-relational/`,
    '/chapters/09-beyond': `${base}/chapters/10-beyond/`,
  },
  markdown: {
    shikiConfig: { themes: { light: 'github-light', dark: 'github-dark' } },
    processor: unified({
      remarkPlugins: [remarkMath],
      rehypePlugins: [rehypeKatex],
    }),
  },
});
