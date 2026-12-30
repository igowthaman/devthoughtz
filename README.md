# Dev Thoughtz

Gowthaman's blog: posts about React, Vite, SEO and other web development problems. Built with [Astro](https://astro.build) as a static site.

## Getting started

Requires Node.js 22.23.4 or later.

```sh
npm install
npm run dev
```

The site runs at `http://localhost:4321`.

| Command           | Action                                        |
| :---------------- | :-------------------------------------------- |
| `npm run dev`     | Start the dev server (drafts included)        |
| `npm run build`   | Build the site to `./dist/` (drafts left out) |
| `npm run preview` | Preview the built site locally                |

## Writing a post

Add a `.md` or `.mdx` file to `src/content/blog/`. The file name becomes the URL: `my-post.md` is served at `/post/my-post/`.

```md
---
title: 'My post'
description: 'One or two sentences, shown on the home page card and in search results.'
pubDate: '2026-04-13'
readTime: '5 min read'
tags: ['React', 'Vite']
draft: true
---

Post content goes here.
```

| Field         | Required | Notes                                                   |
| :------------ | :------- | :------------------------------------------------------ |
| `title`       | Yes      |                                                         |
| `description` | Yes      | Cut to four lines on the home page card                 |
| `pubDate`     | Yes      | Posts are listed newest first                           |
| `updatedDate` | No       | Shown on the post as "Last updated on"                  |
| `readTime`    | No       | Written by hand, shown on the home page card            |
| `tags`        | No       | Shown on the home page card                             |
| `draft`       | No       | `true` hides the post from builds, the feed and sitemap |

The fields are checked at build time against the schema in `src/content.config.ts`.

## Project structure

```text
src/
├── assets/fonts/        Atkinson font files
├── components/          Header, footer, page metadata, date formatting
├── content/blog/        Posts
├── layouts/             Post page layout
├── pages/
│   ├── index.astro      Home page with the post grid
│   ├── post/            Post pages
│   └── rss.xml.js       RSS feed
├── styles/global.css    Global styles, including font sizes
├── consts.ts            Site title and description
├── content.config.ts    Post fields
└── posts.ts             Loads and sorts posts, filters out drafts
```

The site URL, used for canonical links, the sitemap and the RSS feed, is set by `site` in `astro.config.mjs`.

## Credit

Based on Astro's blog starter template, whose styling comes from [Bear Blog](https://github.com/HermanMartinus/bearblog/).
