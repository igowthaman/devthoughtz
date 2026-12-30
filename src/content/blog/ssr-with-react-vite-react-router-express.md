---
title: 'Building Custom SSR with React, Vite and Express'
description: 'Adding server-side rendering to an existing React app without a framework, using an Express server, React Router for routes and Redux for data.'
pubDate: '2026-12-31'
tags: ['React', 'SSR', 'Vite', 'Express']
---

## Back Story

In an earlier post, I shared how we [fixed SEO on a React SPA using dynamic rendering and prerendering](../optimize-spa-for-seo-with-dynamic-rendering-and-prerendering/). It worked, but it was a workaround: bots got a stored copy of the page, and users still got an empty HTML file that filled in later.

The proper fix is server-side rendering (SSR), where everyone gets real HTML in the first response. Moving to a framework like Next.js would have meant rewriting a large part of the app, so I built the SSR setup myself with Vite and Express. If you are still on Create React App, start with [migrating from CRA to Vite](../migrating-from-cra-to-vite/), because everything here depends on Vite.

I have since done this on a large production app too. This post builds the setup on a small sample project, then covers the problems that only showed up at a bigger scale.

## What We Are Building

The sample project uses:

- React 18
- Vite 8
- React Router 6
- Express 5
- Redux Toolkit and React Redux 9
- MUI 5, which uses Emotion for styles

You can compare the two versions on GitHub:

- Client-side rendering (CSR): <https://github.com/igowthaman/games-world/tree/vite>
- Server-side rendering (SSR): <https://github.com/igowthaman/games-world/tree/ssr>

Here is how a page loads in each one:

- **CSR:** Browser → `index.html` with an empty `<div id="root">` → JavaScript bundle → React renders → API call → content appears.
- **SSR:** Browser → Express → API call → React renders to HTML → content appears → JavaScript bundle → React takes over the existing HTML.

That last step is called **hydration**. React doesn't build the page again. It attaches event handlers to the HTML that is already there, which only works if the browser renders exactly what the server did. Most of the work in SSR is keeping those two in sync.

The app gets two entry points that share the same `App.js`:

```text
Server:  server.js  → entry-server.js → App.js
Browser: index.html → entry-client.js → App.js
```

## Step 1: Mark the Gaps in index.html

The server needs to know where to put things, so add three comments to `index.html`:

```html
<head>
  <!-- ...existing tags... -->
  <!--app-css-->
</head>
<body>
  <div id="root"><!--app-html--></div>
  <!--app-state-->
  <script type="module" src="./src/entry-client.js"></script>
</body>
```

They will be replaced with the styles, the rendered HTML and the Redux state. Keep `<!--app-html-->` tight inside the `div`, because extra whitespace there can cause a hydration mismatch.

## Step 2: The Express Server

The server handles two modes. In development, Vite runs inside Express as middleware, so hot reload keeps working. In production, Express serves the built files.

```javascript
import fs from "node:fs/promises";
import express from "express";

const isProduction = process.env.NODE_ENV === "production";
const port = process.env.PORT || 3000;

const app = express();

let vite;
let productionTemplate;
let productionRender;

if (!isProduction) {
  const { createServer } = await import("vite");
  vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
  });
  app.use(vite.middlewares);
} else {
  const compression = (await import("compression")).default;
  const sirv = (await import("sirv")).default;
  app.use(compression());
  app.use(sirv("./build/client", { extensions: [] }));

  productionTemplate = await fs.readFile("./build/client/index.html", "utf-8");
  productionRender = (await import("./build/server/entry-server.js")).render;
}

// "<" is escaped so that data containing "</script>" can't end the script tag
const serializeState = (state) =>
  JSON.stringify(state).replace(/</g, "\\u003c");

app.get(/(.*)/, async (req, res) => {
  try {
    const url = req.originalUrl;
    let template = productionTemplate;
    let render = productionRender;

    if (!isProduction) {
      // Read both on every request, so changes show up without a restart
      template = await fs.readFile("./index.html", "utf-8");
      template = await vite.transformIndexHtml(url, template);
      render = (await vite.ssrLoadModule("/src/entry-server.js")).render;
    }

    const { html, emotionCss, preloadedState } = await render(url);
    const state = `<script>window.__PRELOADED_STATE__ = ${serializeState(preloadedState)}</script>`;

    // Functions, because "$" has a special meaning in a replacement string
    const page = template
      .replace("<!--app-css-->", () => emotionCss)
      .replace("<!--app-html-->", () => html)
      .replace("<!--app-state-->", () => state);

    res.status(200).set({ "Content-Type": "text/html" }).send(page);
  } catch (error) {
    vite?.ssrFixStacktrace(error);
    console.error(error);
    res.status(500).send("Something went wrong");
  }
});

app.listen(port, () => {
  console.log(`Server started at http://localhost:${port}`);
});
```

A few details matter here:

- **`appType: "custom"`** stops Vite from serving `index.html` itself, so our own handler can do it.
- **`extensions: []`** does the same job for `sirv`. Without it, a request for `/` would return the empty `index.html` from the build folder and skip SSR completely.
- **`ssrLoadModule`** compiles and runs the server entry on the fly in development.

## Step 3: The Same Routes on Both Sides

`BrowserRouter` reads the URL from the browser's address bar, which doesn't exist on the server. React Router has `StaticRouter` for this: you give it a URL and it renders the matching route.

The good news is that `App.js` doesn't change at all, as long as the router stays outside it:

```javascript
// entry-client.js
<BrowserRouter>
  <App />
</BrowserRouter>

// entry-server.js
<StaticRouter location={url}>
  <App />
</StaticRouter>
```

Pass the full path, including the leading slash. My first version removed it, so `/explore` became `explore`. No route matched, and every page except the home page came back blank from the server. It was easy to miss, because the browser then rendered the page correctly.

## Step 4: Fetching Data Before Rendering

This is the hardest part. `renderToString` is synchronous: it renders once and returns. It doesn't wait for promises, and `useEffect` and `componentDidMount` never run on the server. So a component that fetches its data in an effect will only ever render its loading state.

The solution is to **render twice**:

1. Render the app once, only to find out which API calls it needs.
2. Run those calls and put the results in Redux.
3. Render again. This time the data is there.

To collect the calls, I used a React context that holds a function:

```javascript
// server/fetchServer.js
import { createContext, useContext } from "react";

const fetchContext = createContext();

export const FetchContextProvider = ({ children, fetchData }) => (
  <fetchContext.Provider value={fetchData}>{children}</fetchContext.Provider>
);

export const useFetchContext = () => {
  const context = useContext(fetchContext);
  // No provider in the browser or in the second render, so do nothing
  if (context === undefined) return () => {};
  return context;
};

// The same thing for class components
export const withFetchContext = (Component) => (props) => {
  const fetchData = useFetchContext();
  return <Component {...props} fetchData={fetchData} />;
};
```

A component then registers what it needs while it renders:

```javascript
const HomePage = () => {
  const { games, isLoading } = useSelector((state) => state.gameList);
  const dispatch = useDispatch();
  const fetchData = useFetchContext();

  // Server: collected during the first render
  fetchData(() => getGames(dispatch));

  // Browser: only if the server didn't already load the data
  useEffect(() => {
    if (games.length === 0) {
      getGames(dispatch);
    }
  }, []);

  // ...
};
```

The effect is still needed. It covers people who reach the page by clicking a link inside the app, and it is a second chance if the API call failed on the server.

The data has to live in Redux, not in component state. Component state is thrown away between the two renders, but the store survives.

## Step 5: The Server Entry

Now `entry-server.js` puts it together:

```javascript
const fetchData = async (app) => {
  const promises = [];
  const collect = (callback) => promises.push(callback());

  // The HTML is ignored, this render only collects the API calls
  renderToStaticMarkup(
    <FetchContextProvider fetchData={collect}>{app}</FetchContextProvider>,
  );
  await Promise.allSettled(promises);
};

export async function render(url) {
  const store = createStore();
  const cache = createCache({ key: "css" });
  const { extractCriticalToChunks, constructStyleTagsFromChunks } =
    createEmotionServer(cache);

  const app = (
    <CacheProvider value={cache}>
      <CssBaseline />
      <div className="App">
        <Provider store={store}>
          <StaticRouter location={url}>
            <App />
          </StaticRouter>
        </Provider>
      </div>
    </CacheProvider>
  );

  await fetchData(app);
  const html = renderToString(app);

  return {
    html,
    emotionCss: constructStyleTagsFromChunks(extractCriticalToChunks(html)),
    preloadedState: store.getState(),
  };
}
```

**Create the store and the style cache inside `render`**, never at the top of the file. A Node server handles many users in one process, so a shared store could show one person's data to someone else.

`Promise.allSettled` is also deliberate. If one API fails, the page still renders with whatever did load.

The Emotion part is for MUI. Its styles are generated while rendering, so without this step the page would appear unstyled until the JavaScript loads. We collect the styles that were used and send them in the `<head>`.

## Step 6: Hydrating in the Browser

The browser must start with the same data as the server, or its first render won't match. That is why the server writes the Redux state into the page. The client entry picks it up:

```javascript
// entry-client.js
const store = createStore(window.__PRELOADED_STATE__);
delete window.__PRELOADED_STATE__;

const cache = createCache({ key: "css" });

ReactDOM.hydrateRoot(
  document.getElementById("root"),
  <div className="App">
    <CacheProvider value={cache}>
      <CssBaseline />
      <Provider store={store}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </Provider>
    </CacheProvider>
  </div>,
);
```

There are two changes from a normal React app: `hydrateRoot` instead of `createRoot`, and a store that starts with the server's data. The Emotion cache needs the same `key` on both sides so it can reuse the styles that are already there.

### Be careful with that state

It is tempting to write `JSON.stringify(state)` straight into the script tag. I did that at first, and it is a security hole. If any text from your API contains `</script>`, the browser ends the script there and treats whatever follows as HTML, so someone could run their own code on your page.

Escaping `<` as `\u003c` closes the hole, and the browser still reads the same value. That is what `serializeState` does in the server code.

There is a quieter bug next to it. In `template.replace("<!--app-html-->", html)`, characters like `$&` inside `html` have a special meaning, so a price or a game title can corrupt the page. Passing a function, `() => html`, avoids it.

## Step 7: Build and Run

SSR needs two builds, one for the browser and one for Node:

```json
"scripts": {
  "start": "node server.js",
  "build": "npm run build:client && npm run build:server",
  "build:client": "vite build --outDir build/client",
  "build:server": "vite build --ssr src/entry-server.js --outDir build/server",
  "preview": "NODE_ENV=production node server.js"
}
```

To check that it works, don't trust the browser, because it will fix a broken server render for you. Look at the raw HTML instead:

```bash
npm run build
npm run preview

# In another terminal
curl http://localhost:3000
```

If your content is in the output, SSR is working. Also check the browser console for hydration warnings, and test the production build as well as development. They can fail in different ways, as the next section shows.

## What Broke: Packages

Development worked, but in production every page returned a 500:

```text
Error [ERR_UNSUPPORTED_DIR_IMPORT]: Directory import
'node_modules/@mui/utils/formatMuiErrorMessage' is not supported
resolving ES modules
```

By default, Vite doesn't bundle packages into the server build. Node loads them from `node_modules`, and Node is much stricter about imports than a bundler. `ssr.noExternal` tells Vite to bundle the ones that can't cope:

```javascript
// vite.config.js
export default defineConfig(({ command }) => ({
  ssr: {
    noExternal: command === "build" ? [/^@mui\//, /^@emotion\//] : [],
  },
}));
```

I limited it to the build because the same setting broke development with `require is not defined`.

You may also see this with older CommonJS packages:

```text
SyntaxError: Named export 'uniqWith' not found. The requested module
'lodash' is a CommonJS module
```

The best fix is an ES module version of the package, such as `lodash-es`. If there isn't one, try `noExternal` for that package too. The one that fails isn't always one you installed, it can be a dependency of a dependency, so read the path in the error.

Keep Vite up to date as well. On 8.0.0, the browser build dropped an export that MUI needs, and hydration failed with `is not a function`. Updating to a newer Vite 8 release fixed it.

## What Changes in a Bigger App

The sample project has one Redux slice and three pages. These are the problems I met when doing the same thing on a large production app.

### Cookies instead of localStorage

The server can't read `localStorage`. If the login token or saved preferences live there, the server renders everyone as logged out, and the page changes after hydration. We moved what the server needs into cookies, which are sent with every request. The [universal-cookie](https://www.npmjs.com/package/universal-cookie) package gives you one API for both sides, and `redux-persist` can save to cookies if you write a small storage adapter for it.

### A separate context for every request

Code deep inside the app may need the current request, for example to read a cookie before calling an API. Passing it through every layer isn't practical, and a global variable would mix up users. Node's [AsyncLocalStorage](https://nodejs.org/api/async_context.html) solves this:

```javascript
import { AsyncLocalStorage } from "node:async_hooks";

export const requestContext = new AsyncLocalStorage();

// In the Express handler
const result = await requestContext.run({ req, res }, () => render(url));

// Anywhere in server code during that request
const { req } = requestContext.getStore();
```

It only exists in Node, so keep the import out of the browser bundle or replace it with an empty version there.

### Screen size

The server doesn't know how wide the screen is, so anything based on `window.innerWidth` breaks. CSS media queries are the best answer, because the same HTML then works on every screen.

Where that wasn't possible, we guessed the device from the user agent and gave the library a fixed width: 767px for phones, 1023px for tablets and 1024px for everything else. `react-responsive` accepts this through its context, and MUI's `useMediaQuery` has an `ssrMatchMedia` option.

We also had a long list that used `react-virtualized`, which measures the window. We replaced it with normal rendering plus an `IntersectionObserver` that loads more cards as you scroll.

### Lazy-loaded components

`renderToString` doesn't wait for `React.lazy`. It sends the `Suspense` fallback, so users and bots get a spinner instead of the content. We used [react-lazy-with-preload](https://www.npmjs.com/package/react-lazy-with-preload) and loaded all the lazy components before the server rendered its first page. The browser has to preload the ones on the current page too, before it hydrates, or the fallback can replace the content that was already there.

Stylesheets that belong to lazy components need the same care. We read Vite's build manifest and added a `<link>` for each one, so the page didn't appear unstyled first.

### Browser-only code

Analytics, maps and some third-party widgets need a real browser. Import them dynamically inside `useEffect`, which never runs on the server.

### You don't need SSR everywhere

SSR costs server time and adds complexity. We only turned it on for the pages that search engines care about and left the rest as a normal SPA. Pages behind a login usually gain very little from it.

## What Is Left

In the sample project, only the home page loads its data on the server. The explore and game pages still fetch in `componentDidMount`, so the server sends their layout and the browser fills in the rest. Moving their data into Redux and registering it with `withFetchContext` would complete them.

## Conclusion

The core of custom SSR is smaller than I expected: an Express server, two entry files and a way to load data before rendering. The hard part is everything around it, such as packages that assume a browser, state that has to match on both sides, and builds that behave differently from development.

For a new project, I would choose a framework that has already solved these problems. For a large existing app, this let us add SSR one page at a time without a rewrite, and I now understand what those frameworks are doing for me.
