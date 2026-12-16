import { writeFileSync } from "node:fs"
import { buildOpenApi } from "../src/openapi.ts"

const document = `${JSON.stringify(buildOpenApi(), null, 2)}\n`
writeFileSync(new URL("../openapi.json", import.meta.url), document)
