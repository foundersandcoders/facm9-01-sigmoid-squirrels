// Writes the contract's JSON Schema to schema/research-contract.schema.json. Run with `pnpm contract:schema`.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildJsonSchema } from "../src/index";

const target = new URL("../schema/research-contract.schema.json", import.meta.url);
mkdirSync(new URL(".", target), { recursive: true });
writeFileSync(target, buildJsonSchema());
console.log(`Wrote ${fileURLToPath(target)}`);
