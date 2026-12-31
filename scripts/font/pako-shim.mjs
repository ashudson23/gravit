import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const pako = createRequire(resolve(root, "package.json"))("pako");
export const inflate = pako.inflate;
export default pako;
