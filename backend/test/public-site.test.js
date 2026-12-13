const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, describe, it } = require("node:test");
const { createPublicSiteApp } = require("../src/public-site");

const state = { maintenanceMode: 0, unavailable: false };
let siteDirectory;
let privateUploadDirectory;
const pool = {
  async execute() {
    if (state.unavailable) {
      throw new Error("database unavailable");
    }
    return [[{ setting_value: String(state.maintenanceMode), updated_at: "2026-10-23T07:00:00.000Z" }], []];
  },
};

let server;
let baseUrl;

before(async () => {
  siteDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "fetman-public-site-test-"));
  await fs.copyFile(
    path.resolve(__dirname, "../../index.html"),
    path.join(siteDirectory, "index.html"),
  );
  await fs.copyFile(
    path.resolve(__dirname, "../../maintenance.html"),
    path.join(siteDirectory, "maintenance.html"),
  );

  const publicPages = {
    "about.html": "About page fixture",
    "graphic-design.html": "Graphic design page fixture",
    "it-services.html": "IT services page fixture",
    "pricing.html": "Pricing page fixture",
    "contact.html": "Contact page fixture",
  };

  for (const [fileName, pageContent] of Object.entries(publicPages)) {
    await fs.writeFile(path.join(siteDirectory, fileName), pageContent);
  }

  const brandDirectory = path.join(siteDirectory, "assets", "brand");
  await fs.mkdir(brandDirectory, { recursive: true });
  await fs.copyFile(
    path.resolve(__dirname, "../../assets/brand/fetmanlogo.webp"),
    path.join(brandDirectory, "fetmanlogo.webp"),
  );
  privateUploadDirectory = path.join(
    siteDirectory,
    "backend",
    "secure-uploads",
    "design",
  );
  await fs.mkdir(privateUploadDirectory, { recursive: true });
  await fs.writeFile(path.join(privateUploadDirectory, "test-upload.txt"), "test-only upload");

  server = createPublicSiteApp({ pool, siteDirectory }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  try {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    if (siteDirectory) {
      await fs.rm(siteDirectory, { recursive: true, force: true });
    }
  }
});

describe("public site maintenance enforcement", () => {
  it("serves the normal homepage while maintenance mode is OFF", async () => {
    state.maintenanceMode = 0;
    const response = await fetch(`${baseUrl}/`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Fetman Digital/);
    assert.match(html, /<section class="section work-preview homepage-work" id="portfolio">/);
    assert.ok(html.includes("Selected work"));
    assert.ok(html.includes("A small selection of published work."));
  });


  it("serves all public pages through clean URLs", async () => {
    state.maintenanceMode = 0;

    const routes = {
      "/about": "About page fixture",
      "/graphic-design": "Graphic design page fixture",
      "/it-services": "IT services page fixture",
      "/pricing": "Pricing page fixture",
      "/contact": "Contact page fixture",
    };

    for (const [route, expectedContent] of Object.entries(routes)) {
      const response = await fetch(`${baseUrl}${route}`);
      assert.equal(response.status, 200, `${route} should return HTTP 200`);
      assert.match(response.headers.get("content-type") || "", /^text\/html\b/);
      assert.equal(await response.text(), expectedContent);
    }
  });

  it("permanently redirects legacy HTML page URLs to clean URLs", async () => {
    state.maintenanceMode = 0;

    const redirects = {
      "/about.html": "/about",
      "/graphic-design.html": "/graphic-design",
      "/it-services.html": "/it-services",
      "/pricing.html": "/pricing",
      "/contact.html": "/contact",
      "/index.html": "/",
    };

    for (const [oldRoute, newRoute] of Object.entries(redirects)) {
      const response = await fetch(`${baseUrl}${oldRoute}?source=legacy`, {
        redirect: "manual",
      });

      assert.equal(response.status, 301, `${oldRoute} should return HTTP 301`);
      assert.equal(
        response.headers.get("location"),
        `${newRoute}?source=legacy`,
        `${oldRoute} should redirect to ${newRoute} and preserve its query string`,
      );
    }
  });

  it("serves the approved Fetman WebP logo with the correct content type", async () => {
    state.maintenanceMode = 0;
    const response = await fetch(`${baseUrl}/assets/brand/fetmanlogo.webp`);
    const actual = Buffer.from(await response.arrayBuffer());
    const expected = await fs.readFile(
      path.resolve(__dirname, "../../assets/brand/fetmanlogo.webp"),
    );

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /^image\/webp\b/);
    assert.deepEqual(actual, expected);
  });

  it("serves only the branded maintenance page for every public path while ON", async () => {
    state.maintenanceMode = 1;
    const homepage = await fetch(`${baseUrl}/`);
    const assetPath = await fetch(`${baseUrl}/public-portfolio.js`);
    const html = await homepage.text();

    assert.equal(homepage.status, 503);
    assert.equal(homepage.headers.get("cache-control"), "no-store");
    assert.equal(homepage.headers.get("retry-after"), "300");
    assert.match(html, /We’re making/);
    assert.doesNotMatch(html, /Our Work|Kwenzekile Solutions/);
    assert.equal(assetPath.status, 503);
    assert.match(await assetPath.text(), /We’re making/);
  });

  it("does not expose management source paths through the public static server", async () => {
    state.maintenanceMode = 0;
    const source = await fetch(`${baseUrl}/backend/src/server.js`);
    const dependencies = await fetch(`${baseUrl}/management-frontend/package.json`);
    assert.equal(source.status, 404);
    assert.equal(dependencies.status, 404);
  });

  it("does not serve private design uploads through encoded or normalized paths", async () => {
    state.maintenanceMode = 0;
    const entries = await fs.readdir(privateUploadDirectory, {
      withFileTypes: true,
    });
    const upload = entries.find((entry) => entry.isFile());
    assert.ok(upload, "expected a private design upload for this regression test");

    for (const separator of ["%2F", "%5C"]) {
      const encodedPath =
        `/backend${separator}secure-uploads${separator}design${separator}` +
        encodeURIComponent(upload.name);
      const encodedResponse = await fetch(`${baseUrl}${encodedPath}`);
      assert.equal(encodedResponse.status, 404);
    }

    const normalizedPath = `/public/../backend/secure-uploads/design/${upload.name}`;
    const normalizedResponse = await new Promise((resolve, reject) => {
      const request = http.get(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path: normalizedPath,
        },
        resolve,
      );
      request.once("error", reject);
    });
    normalizedResponse.resume();
    assert.equal(normalizedResponse.statusCode, 404);
  });

  it("fails closed with the public maintenance page when the saved state cannot be read", async () => {
    state.unavailable = true;
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      const response = await fetch(`${baseUrl}/`);
      assert.equal(response.status, 503);
      assert.match(await response.text(), /We’re making/);
    } finally {
      state.unavailable = false;
      state.maintenanceMode = 0;
      console.error = originalConsoleError;
    }
  });
});
