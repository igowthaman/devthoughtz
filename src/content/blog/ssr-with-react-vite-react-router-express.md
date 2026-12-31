---
title: 'Building Custom SSR with React, Vite and Express'
description: 'Adding server-side rendering to an existing React app without a framework, using an Express server, React Router for routes and Redux for data.'
pubDate: '2026-12-31'
tags: ['React', 'SSR', 'Vite', 'Express']
---

## Back Story

In my earlier post I described how we went about [fixing the SEO on a React SPA via dynamic rendering and prerendering](../optimize-spa-for-seo-with-dynamic-rendering-and-prerendering/). It worked, but it was a workaround. The bots got a static copy of the page and the users still got the normal SPA version.

The proper fix would be server side rendering (SSR) where everyone gets real HTML in the first response. Going to a framework like Next.js would have meant a massive re-write so I built our own custom SSR solution using Vite and Express. If you're still on Create React App then you should start by [migrating from CRA to Vite](../migrating-from-cra-to-vite/) as everything we're talking about here is depends on Vite.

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

That final step is **hydration**. React doesn't re-render the page. It attaches event handlers to the HTML that's already there, and that only works if the browser is rendering precisely what the server rendered. Most of the work in SSR is in keeping those two in step.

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

They'll be replaced with the styles, the rendered HTML and the Redux state. Keep `<!--app-html-->` as tight as possible inside the `div` as any extra whitespace there can cause a hydration mismatch.

## Step 2: The Express Server

The server supports two modes. In dev we have Vite running as middleware within Express so hot reload continues to work. In production we have Express serving the built files.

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

- **`appType: "custom"`** stops Vite from serving `index.html` on its own so our own handler can serve it.
- **`extensions: []`** does the same job for `sirv`. Without it a request for `/` would just return the empty `index.html` from the build folder and completely skip SSR.
- **`ssrLoadModule`** compiles and runs the server entry on the fly in development.

## Step 3: The Same Routes on Both Sides

`BrowserRouter` reads the URL off the browser's address bar (which of course doesn't exist on the server). React Router has a `StaticRouter` for this: you give it a URL and it renders the matching route.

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

Pass the full path including the leading slash. My first version didn't have it so `/explore` became `explore`. No route matched and every page apart from the home page came back blank from the server. It was very easy to miss as the browser then correctly rendered the page.

## Step 4: Fetching Data Before Rendering

This is the tricky bit. `renderToString` is synchronous. It renders once and then returns. It doesn't wait for promises and `useEffect` / `componentDidMount` will never run on the server. So a component which is fetching its data in an effect will only ever render its loading state.

The solution is to **render twice**:

1. Render the app once and then just work out which API calls it's going to need.
2. Run those calls and get the results into Redux.
3. Render again. The data is there this time.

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

The effect is still required. It's for people who get to the page via a link within the app and is a second chance if the API call fails on the server side.

The data has to live in Redux not in component state. Component state gets discarded between the two renders, the store doesn't.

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

**Create the store and the style cache inside `render`**, not at the top of the file. A Node server will be handling many users in a single process so a shared store could potentially serve one user's data to another.

`Promise.allSettled` is also intentional. If one API fails then the page still renders with whatever did load.

The Emotion part is for MUI. The styles are generated on render so without that step the page would be completely unstyled until the JS has loaded. We collect the styles that were used and then send them in the `<head>`.

## Step 6: Hydrating in the Browser

The browser has to start off with the same data as the server, otherwise its first render won't match. That's why the server writes the Redux state into the page. The client entry picks it up:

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

There are two changes from a normal React app: `hydrateRoot` instead of `createRoot`, and a store that starts with the server's data. The Emotion cache needs the same `key` on both sides so that it can reuse the styles that are already there.

### Be careful with that state

It's very tempting to just stick `JSON.stringify(state)` straight into the script tag. I did that initially and it's a security hole. If any of the text from your API contains `</script>` the browser will terminate the script there and treat everything that comes after as HTML. That means someone could inject their own code onto your page.

Escaping `<` as `\u003c` closes the hole and the browser still sees the same value. That's what `serializeState` does in the server code.

There's a slightly quieter bug next to it. In the `template.replace("<!--app-html-->", html)` bit, characters like `$&` inside the `html` have a special meaning so a price or a game title could corrupt the page. Passing a function `() => html` gets around that.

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

To verify it works, don't trust the browser as it will simply fix the broken server render for you. Look at the raw HTML instead:

```bash
npm run build
npm run preview

# In another terminal
curl http://localhost:3000
```

If your content is in the output then SSR is working. Also check the browser console for hydration warnings and test both the production and development builds as they can fail in different ways (as the next section illustrates).

## What Broke: Packages

Development worked, but in production every page returned a 500:

```text
Error [ERR_UNSUPPORTED_DIR_IMPORT]: Directory import
'node_modules/@mui/utils/formatMuiErrorMessage' is not supported
resolving ES modules
```

By default Vite doesn't bundle the packages into the server build. Node loads them from `node_modules` and Node is far more strict about imports than a bundler. `ssr.noExternal` tells Vite to bundle the ones that can't cope:

```javascript
// vite.config.js
export default defineConfig(({ command }) => ({
  ssr: {
    noExternal: command === "build" ? [/^@mui\//, /^@emotion\//] : [],
  },
}));
```

I limited it to the build as the same setting broke development (`require is not defined`).

You may also see this with older CommonJS packages:

```text
SyntaxError: Named export 'uniqWith' not found. The requested module
'lodash' is a CommonJS module
```

The best bet is an ES module version of the package (e.g. `lodash-es`). If there isn't one, try `noExternal` on that package as well. The one that fails isn't necessarily one that you've installed - it could be a dependency of a dependency so you need to look at the full path in the error.

Keep Vite updated as well. On 8.0.0 the browser build dropped an export that MUI requires and we were getting hydration errors with `is not a function`. Upgrading to a more recent Vite 8 version sorted that.

## What Changes in a Bigger App

The sample project has one Redux slice and three pages. These are the problems I encountered when doing the same thing on a fairly large production app.

### Cookies instead of localStorage

The server can't read from `localStorage`. If the login token or the saved preferences are stored there then the server will effectively log everyone out and the page will change after hydration. We've moved what the server needs into cookies (which are sent with every request). We use the [universal-cookie](https://www.npmjs.com/package/universal-cookie) package which gives you a single API on both the client and the server. You can then use `redux-persist` to save to cookies if you write a small storage adapter for it.

### A separate context for every request

Code deep inside the app may well need the current request (e.g. to read a cookie before calling an API). It's not practical to pass it through every layer and a global variable would be a nightmare as it could mix up users. Node's [AsyncLocalStorage](https://nodejs.org/api/async_context.html) solves this:

```javascript
import { AsyncLocalStorage } from "node:async_hooks";

export const requestContext = new AsyncLocalStorage();

// In the Express handler
const result = await requestContext.run({ req, res }, () => render(url));

// Anywhere in server code during that request
const { req } = requestContext.getStore();
```

It only exists in Node so either keep the import out of the browser bundle or replace it with an empty version in the browser bundle.

### Screen size

The server has no idea how wide the screen is so anything that's based on `window.innerWidth` is going to break. CSS media queries are the way to go in that case as the same HTML then works across every screen.

Where that wasn't possible we just guessed the device from the user agent and gave the library a fixed width (767px for phones, 1023px for tablets and 1024px for everything else). `react-responsive` takes that in via its context and MUI's `useMediaQuery` has an `ssrMatchMedia` option.

We also had a rather long list that was using `react-virtualized` which was measuring the window. We've replaced that with standard rendering and an `IntersectionObserver` which will then load more cards as you scroll.

### Lazy-loaded components

`renderToString` doesn't wait for `React.lazy`. It just sends the `Suspense` fallback so you get a spinner for users and bots rather than the content. We've used [react-lazy-with-preload](https://www.npmjs.com/package/react-lazy-with-preload) and have preloaded all the lazy components before the server even renders its first page. The browser also has to preload the ones on the current page prior to hydrating, otherwise the fallback will end up replacing the content that was already there.

Stylesheets for lazy loaded components require the same attention. We've read the Vite build manifest and added a `<link>` for each of them so the page didn't look completely unstyled on first load.

### Browser-only code

Analytics, maps and a few of the third party widgets require a real browser. Import them dynamically inside a `useEffect` which of course doesn't run on the server.

### You don't need SSR everywhere

SSR costs server time and adds complexity. We only turned it on for the pages that search engines actually care about and left the rest as a normal SPA. Pages that are behind a login generally don't get much benefit from it.

## What Is Left

In the sample project only the home page loads its data on the server. The explore and game pages still do their data fetching in `componentDidMount` so the server just sends them the layout and the browser fills in the rest. The explore and game pages would load on the server too if you moved their data into Redux and registered it with `withFetchContext`.

## Conclusion

The guts of custom SSR are actually pretty minimal really: an Express server, two entry points and a way of loading the data prior to rendering. The tricky bit is everything else around it really (packages that assume you're in a browser, state that has to be in sync on both sides, builds that behave differently in dev etc).

For a new project I'd go with a framework that's already solved those issues. For a large existing app we can add SSR one page at a time without a full rewrite and I now fully understand what those frameworks are actually doing for us.
