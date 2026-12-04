// Builds the website for the live site, always in production mode.
//
// A developer's .env often says NODE_ENV=development (the server wants that on a laptop). Vite reads .env too, and without this the built
// website would contain React's slower, much larger development version, and a deploy zip made on that laptop would carry it to the live
// site. NODE_ENV has to be set before Vite is loaded: once it is set, Vite leaves it alone.
process.env.NODE_ENV = "production";

const { build } = await import("vite");
await build();
