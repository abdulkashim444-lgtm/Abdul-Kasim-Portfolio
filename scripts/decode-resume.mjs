import { readFileSync, writeFileSync } from "node:fs";
const b64 = readFileSync(new URL("../public/Abdul_Kasim_Resume.pdf.b64", import.meta.url), "utf8");
writeFileSync(new URL("../public/Abdul_Kasim_Resume.pdf", import.meta.url), Buffer.from(b64.replace(/\s/g, ""), "base64"));
console.log("resume pdf written");
