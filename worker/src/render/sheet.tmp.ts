import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
const [out, ...files] = process.argv.slice(2);
const imgs = files.map((f) => `<img src="data:image/jpeg;base64,${readFileSync(f).toString("base64")}">`).join("");
const b = await chromium.launch({ channel: "chrome" });
const p = await b.newPage({ viewport: { width: 1800, height: 800 } });
await p.setContent(`<body style="margin:0;background:#ddd;display:flex;flex-wrap:wrap;gap:8px;padding:8px">${imgs}<style>img{height:380px}</style></body>`);
writeFileSync(out!, await p.screenshot({ type: "jpeg", quality: 80, fullPage: true }));
await b.close();
