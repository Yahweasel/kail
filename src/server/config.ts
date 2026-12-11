import * as fs from "fs/promises";

// Find the config path
let configPath = "config";
for (let ai = 2; ai < process.argv.length; ai++) {
    const arg = process.argv[ai];
    if (arg === "-c")
        configPath = "" + process.argv[++ai];
}

/**
 * Server configuration loaded from config/config.json.
 */
export const config = JSON.parse(await fs.readFile(`${configPath}/config.json`, "utf8"));
config.path = configPath;
