---
title: 'SSR with React, Vite, React Router, Express'
description: 'Implementing Server-Side Rendering (SSR) with React, Vite, React Router, and Express can significantly enhance the performance and SEO of your web application. In this guide, we will walk through the steps to set up SSR using these technologies, providing you with a robust foundation for building high-performance React applications.'
pubDate: '2026-04-27'
readTime: '5 min read'
tags: ['React', 'Vite', 'SSR', 'Frontend', 'Architecture', 'SEO', 'Express']
draft: true
---

## Back Story

In recent posts, I have shared my experience with [optimizing a legacy Single Page Application (SPA) for SEO using Dynamic Rendering and Prerendering techniques](../optimize-spa-for-seo-with-dynamic-rendering-and-prerendering/). While these solutions provided significant improvements in search engine visibility, I wanted to explore a more robust and scalable approach to address the SEO challenges of SPAs. This led me to experiment with Custom Server Side Rendering Framework (SSR) using Vite and Express. If you are struck with CRA (Create React App) and want to migrate to Vite, I have also shared my experience with [migrating Create React App (CRA) to Vite](../migrating-from-cra-to-vite/). In this post, I will walk you through the steps I took to implement server-side rendering with Express server, routing with React Router and data sharing from server to client with Redux.

## Let's dive in

Tech stack used in this project:

- React 18
- Vite 8
- React Router 6
- Express
- React Redux 9
- MUI 5

For this post I have taken the same sample project which was created using CRA and migrated it to Vite. You can find the source code for this project on GitHub:

CSR version: <https://github.com/igowthaman/games-world/tree/vite>

SSR version: <https://github.com/igowthaman/games-world/tree/ssr>

Before getting started, let's understand how our application currently works and how we are going to implement SSR.

- CSR : Browser → CDN → index.html → JavaScript bundle → createRoot() → React generates the DOM.

## Get Start with Server

Now, to start SSR, we need a server to render our React components on the server side. We will use Express.js for this purpose. First, we need to set up an Express server that will handle incoming requests and render our React components on the server side.

```javascript
import fs from "node:fs/promises";
import express from "express";
import { Transform } from "node:stream";
import crypto from "node:crypto";

// Constants
const isProduction = process.env.NODE_ENV === "production";
const port = process.env.PORT || 3000;
const base = process.env.BASE || "/";

// Cached production assets
const templateHtml = isProduction
  ? await fs.readFile("./build/client/index.html", "utf-8")
  : "";

// Create http server
const app = express();

// Add Vite or respective production middlewares
let vite;
if (!isProduction) {
  const { createServer } = await import("vite");
  vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    base,
  });
  app.use(vite.middlewares);
} else {
  const compression = (await import("compression")).default;
  const sirv = (await import("sirv")).default;
  app.use(compression());
  app.use(base, sirv("./build/client", { extensions: [] }));
}

// Serve HTML
app.get(/(.*)/, async (req, res) => {
  try {
    const url = req.originalUrl.replace(base, "");

    let template;
    let render;
    if (!isProduction) {
      // Always read fresh template in development
      template = await fs.readFile("./index.html", "utf-8");
      template = await vite.transformIndexHtml(url, template);
      render = (await vite.ssrLoadModule("./src/entry-server.js")).render;
    } else {
      template = templateHtml;
      render = (await import("./build/server/entry-server.js")).render;
    }

    const nonce = crypto.randomBytes(16).toString("base64");

    res.set({ "Content-Type": "text/html" });

    const {html , emotionCss, preloadedState } = await render(url);
    template = template.replace("<!--app-css-->", emotionCss);
    template = template.replace("<!--app-head-->", `<meta nonce="${nonce}">`);
    template = template.replace("<!--app-html-->", html); 
    template = template.replace("<!-- app-state -->", `<script>window.__PRELOADED_STATE__ = ${JSON.stringify(preloadedState)}</script>`);

    res.status(200);

    res.send(template);
  } catch (e) {
    vite?.ssrFixStacktrace(e);
    console.log("catch", e.message, e.stack);
    res.status(500).end(e.stack);
  }
});

// Start http server
app.listen(port, () => {
  console.log(`Server started at http://localhost:${port}`);
});
```

<!-- We will also use React Router to handle routing on both the client and server sides. Additionally, we will use Redux to manage the application state and share data between the server and client. -->
