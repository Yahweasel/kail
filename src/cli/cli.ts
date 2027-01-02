/*!
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */

import * as iface from "../client/iface";
import * as proc from "../client/proc";
import "../client/public";

import * as fs from "fs/promises";
import * as path from "path";

declare let KAIL: iface.KAIL;

// Handle arguments
function usage() {
    console.log(
`Use: kail-cli [conversation file] [options]
Options:
    -c|--config <config file>
    -m|--model <model name>
    -p|--prompt-file <prompt file>
    -P|--prompt <prompt>
    -t|--list-tools
`);
}

let mode: "ai" | "tools-list" = "ai";
let configFile: string | null = null;
let cmdLineModel: string | null = null;
let convFile: string | null = null;
let promptFile: string | null = null;
let prompt: string | null = null;
for (let ai = 2; ai < process.argv.length; ai++) {
    const arg = process.argv[ai];
    if (arg[0] === "-") {
        switch (arg) {
            case "-c":
            case "--config":
                configFile = process.argv[++ai];
                break;

            case "-m":
            case "--model":
                cmdLineModel = process.argv[++ai];
                break;

            case "-p":
            case "--prompt-file":
                promptFile = process.argv[++ai];
                break;

            case "-P":
            case "--prompt":
                prompt = process.argv[++ai];
                break;

            case "-t":
            case "--list-tools":
                mode = "tools-list";
                break;

            case "-h":
            case "--help":
                usage();
                process.exit(0);

            default:
                usage();
                process.exit(1);
        }

    } else if (!convFile) {
        convFile = arg;

    } else {
        usage();
        process.exit(1);

    }
}

interface Config {
    /**
     * Model to run.
     */
    model: string;

    /**
     * KAIL host to connect to.
     */
    host?: string;

    /**
     * API to use.
     */
    api?: iface.AIAPI;

    /**
     * Additional request parameters to send with every request.
     */
    reqParams?: any;

    /**
     * Whitelist of tools to enable. By default, all tools are enabled.
     */
    whitelist?: string[];

    /**
     * Blacklist of tools to disable.
     */
    blacklist?: string[];

    /**
     * Whether to use billion-context.
     */
    bili?: boolean;
}

// Try to get our configuration
let config: Config = <any> {};
if (configFile) {
    config = JSON.parse(await fs.readFile(configFile, "utf8"));
} else {
    try {
        config = JSON.parse(await fs.readFile("kail-cli-config.json", "utf8"));
    } catch (ex) {
        try {
            config = JSON.parse(await fs.readFile(
                `${path.dirname(process.argv[1])}/kail-cli-config.json`, "utf8"
            ));
        } catch (ex) {}
    }
}

if (cmdLineModel)
    config.model = cmdLineModel;
if (!config.model) {
    console.error(
`You must provide a model, either through config.model or the -m command line
argument.
`);
    process.exit(1);
}

const api: iface.AIAPI = config.api || "anthropic";
const apiTarget = (api === "openai") ? "chat/completions" : "messages";
const bili = !!config.bili ? "/bili" : "";
KAIL.cliConfig = config;
KAIL.host = config.host || "http://localhost:8189";
KAIL.model = config.model;

// Load tools
{
    const toolDir = `${path.dirname(process.argv[1])}/plugins/client`;
    for (const file of await fs.readdir(toolDir)) {
        if (!/\.mjs$/.test(file))
            continue;
        try {
            await import(`${toolDir}/${file}`);
        } catch (ex) {
            console.error(ex);
        }
    }

    if (config.whitelist) {
        for (const tool in KAIL.tools)
            KAIL.tools[tool].enabled = false;
        for (const tool of config.whitelist) {
            if (tool in KAIL.tools)
                KAIL.tools[tool].enabled = true;
        }
    }

    if (config.blacklist) {
        for (const tool of config.blacklist) {
            if (tool in KAIL.tools)
                KAIL.tools[tool].enabled = false;
        }
    }
}

if (mode === "tools-list") {
    // We were only asked to list the tools
    console.log(JSON.stringify(Object.keys(KAIL.tools)));
    process.exit(0);
}


/**
 * Perform completion steps on this conversation. What exactly constitutes
 * completion steps depends on the conversation, but generally, a user message
 * expects a response, and an assistant message may want to use a tool.
 * @param conv  Conversation to complete
 */
export async function complete(conv: iface.Conversation) {
    const turns: iface.ToolTurnFunction[] = [];
    for (const nm in KAIL.tools) {
        const tool = KAIL.tools[nm];
        if (tool.turn && tool.enabled)
            turns.push(tool.turn);
    }

    while (true) {
        const lastMessage = conv.messages[conv.messages.length-1];

        // Check any turn tools
        {
            let redo = false;
            for (const turn of turns) {
                const res = await turn(conv);
                if (res) {
                    if (res.redoTurn) {
                        redo = true;
                        break;
                    }
                }
            }
            if (redo)
                continue;
        }

        // Collect tool calls
        let toolCalls: (iface.FunctionCall | iface.MessageContentTool)[] | null = null;
        if (lastMessage.role === "assistant") {
            toolCalls = [];
            if (typeof lastMessage.content !== "string") {
                toolCalls.push.apply(
                    toolCalls,
                    lastMessage.content.filter(x => x.type === "tool_use")
                );
            }
            if (lastMessage.tool_calls) {
                toolCalls.push.apply(
                    toolCalls,
                    lastMessage.tool_calls
                );
            }
        }

        if (
            !lastMessage ||
            lastMessage.role === "user" ||
            lastMessage.role === "tool"
        ) {
            // Need assistant completion
            if (!await completeAssistant(conv))
                break;

        } else if (toolCalls && toolCalls.length) {
            // Assistant message, but with function calls
            for (const tca of toolCalls) {
                // Regularize
                let id: string;
                let name: string;
                let args: string;

                if ((<iface.FunctionCall> tca).function) {
                    const tc = <iface.FunctionCall> tca;
                    id = tc.id;
                    name = tc.function.name;
                    args = tc.function.arguments;
                } else {
                    const tc = <iface.MessageContentTool> tca;
                    id = tc.id;
                    name = tc.name;
                    args = tc.input;
                }

                const tool = KAIL.tools[name];

                const msg: iface.Message = {
                    role: "tool",
                    tool_call_id: id,
                    content: ""
                };

                if (lastMessage.kail_hidden)
                    msg.kail_hidden = true;

                const toolRes = await (async () => {
                    if (tool) {
                        try {
                            return await tool.function!(conv, args);
                        } catch (ex) {
                            return `ERROR: ${ex}`;
                        }
                    } else {
                        return "";
                    }
                })();

                if ((<iface.ToolAction> toolRes).response) {
                    const act = <iface.ToolAction> toolRes;
                    msg.content = act.response;
                    if (act.meta)
                        msg._meta = act.meta;
                } else {
                    msg.content = <any> toolRes;
                }

                /* MCP is allowed to send some alt formats that we don't/can't
                 * support. */
                if (msg.content instanceof Array) {
                    for (let pi = 0; pi < msg.content.length; pi++) {
                        const part = <any> msg.content[pi];
                        if (part.type === "image") {
                            part.type = "image_url";
                            part.image_url = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;

                        } else if (part.type === "audio") {
                            part.type = "input_audio";
                            part.input_audio = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;

                        } else if (part.type === "resource_link") {
                            msg.content.splice(pi, 1);
                            pi--;

                        }
                    }
                }

                conv.messages.push(msg);
            }

        } else {
            // Complete
            break;

        }

        // Save the conversation as it is now
        if (convFile) {
            await fs.writeFile(`${convFile}.tmp`, JSON.stringify(conv, null, 2));
            await fs.rename(`${convFile}.tmp`, convFile);
        }
    }
}

/**
 * Complete an assistant message (call the AI) and handle streaming response.
 * @param conv  Conversation to complete
 * @returns True if completion succeeded, false if cancelled or failed
 */
async function completeAssistant(conv: iface.Conversation) {
    const msg = conv.inProgress = <iface.Message> {
        role: "assistant",
        content: []
    };

    const toolCalls: iface.MessageContentTool[] = [];

    try {
        const inputMessages = proc.dataFixup(conv.messages, api);

        // Set up our query with the settings
        const req: any = {
            model: config.model,
            stream: true,
            messages: inputMessages
        };

        if (api === "anthropic") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => ({
                    name: x.name,
                    description: x.schema.function.description,
                    input_schema: x.schema.function.parameters
                }));
            req.max_tokens = 1024*1024*1024;
        } else if (api === "openai") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => x.schema);
        } else throw Error("unreachable");

        // Other request parameters
        if (config.reqParams)
            Object.assign(req, config.reqParams);


        // Query the AI
        const reqInit: RequestInit = {
            method: "POST",
            headers: {
                "content-type": "application/json"
            },
            body: JSON.stringify(req)
        };
        let f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);

        if (f.status === 413 /* content too large */) {
            // Try lossy
            req.messages = await proc.lossyConversation(inputMessages);
            reqInit.body = JSON.stringify(req);
            f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        }

        if (f.status < 200 || f.status >= 300) {
            let detail = null;
            try {
                detail = await f.json();
            } catch (ex) {}
            throw Error(`${f.status} ${f.statusText}: ${JSON.stringify(detail)}`);
        }

        // Get and stream the content
        let input = "";
        const tdr = new TextDecoderStream();
        f.body!.pipeTo(tdr.writable);
        for await (const chunk of tdr.readable) {
            input += chunk;
            const lines = input.split("\n");
            input = lines.pop()!;
            for (const line of lines) {
                if (!line || line === ":") continue;
                const parts = /^([^:]*): *(.*)/.exec(line);
                if (!parts) {
                    throw Error(
                        `Invalid data from completion server: ${JSON.stringify(line)}`
                    );
                }
                if (parts[1] !== "data") continue;
                if (parts[2][0] === "[") continue;
                const delta = proc.deltaRegularize(JSON.parse(parts[2]));
                if (!delta) continue;

                // Get out the current content part
                let contentPartIdx = -1;
                let contentPart: iface.MessageContent | null = null;
                let contentPartNew = false;
                if (
                    delta.content.type !== "none" &&
                    (api !== "openai" || delta.content.type !== "tool_use")
                ) {
                    const content = <iface.MessageContent[]> msg.content;

                    let idx = delta.index;
                    if (idx < 0) {
                        /* Check if we should be using the last one or making a
                         * new one. */
                        if (
                            msg.content.length > 0 &&
                            (
                                delta.content.type === "thinking" ||
                                delta.content.type === "text" ||
                                delta.content.type === "tool_use"
                            )
                        ) {
                            idx = msg.content.length - 1;
                            contentPart = content[idx];
                            if (contentPart.type !== delta.content.type)
                                idx++;
                        } else {
                            idx = msg.content.length;
                        }
                    }

                    // Get up to this part
                    while (idx > msg.content.length) {
                        (<iface.MessageContent[]> msg.content).push({
                            type: "thinking",
                            thinking: ""
                        });
                    }

                    // And possibly append it
                    if (idx >= msg.content.length) {
                        if (delta.content.type === "thinking") {
                            content.push({
                                type: "thinking",
                                thinking: ""
                            });

                        } else if (delta.content.type === "text") {
                            content.push({
                                type: "text",
                                text: ""
                            });

                        } else if (delta.content.type === "tool_use") {
                            content.push({
                                type: "tool_use",
                                id: "",
                                name: "",
                                input: ""
                            });

                        } else {
                            content.push(delta.content);

                            /* We've already consumed this content, so don't try to
                             * re-append it. */
                            delta.content = {
                                type: "none"
                            };

                        }

                        contentPartNew = true;
                    }

                    contentPartIdx = idx;
                    contentPart = content[idx];
                }

                // Print metadata
                if (contentPartNew && contentPartIdx > 0) {
                    const lastPart =
                        (<iface.MessageContent[]> msg.content)[contentPartIdx-1];
                    if (lastPart.type === "thinking")
                        process.stdout.write("\n</think>\n");
                    else if (lastPart.type === "text")
                        process.stdout.write("\n");
                    else if (lastPart.type === "tool_use")
                        process.stdout.write("\n</tool>\n");
                }
                if (contentPartNew && contentPart && contentPart.type === "thinking")
                    process.stdout.write("<think>\n");

                // Append this delta, whatever it may be
                switch (delta.content.type) {
                    case "thinking":
                        process.stdout.write(delta.content.thinking);
                        (<iface.MessageContentThinking> contentPart!).thinking +=
                            delta.content.thinking;
                        break;

                    case "tool_use":
                    {
                        // For tool use we need to do our own selection
                        let tc = <iface.MessageContentTool> contentPart!;
                        if (api === "openai") {
                            if (delta.index < 0 && delta.content.id) {
                                // Try to find it by ID
                                for (let tcidx = 0; tcidx < toolCalls.length; tcidx++) {
                                    if (toolCalls[tcidx].id === delta.content.id) {
                                        delta.index = tcidx;
                                        break;
                                    }
                                }

                                if (delta.index < 0) {
                                    // Didn't find it, make a new one
                                    delta.index = toolCalls.length;
                                }
                            }

                            if (delta.index < 0) {
                                // Use the most recent one or start fresh
                                if (toolCalls.length)
                                    delta.index = toolCalls.length - 1;
                                else
                                    delta.index = 0;
                            }

                            while (delta.index >= toolCalls.length) {
                                tc = {
                                    type: "tool_use",
                                    id: "",
                                    name: "",
                                    input: ""
                                };
                                toolCalls.push(tc);
                                (<iface.MessageContent[]> msg.content).push(tc);
                            }
                            tc = toolCalls[delta.index];
                        }

                        // We need to detect when we've changed tools by ID
                        if (
                            delta.content.id && tc.id &&
                            delta.content.id !== tc.id
                        ) {
                            tc = {
                                type: "tool_use",
                                id: "",
                                name: "",
                                input: ""
                            };
                            (<iface.MessageContent[]> msg.content).push(tc);
                        }

                        if (!tc.id)
                            process.stdout.write("<tool>\n");

                        if (delta.content.id)
                            tc.id += delta.content.id;
                        if (delta.content.call_id) {
                            tc.call_id = tc.call_id || "";
                            tc.call_id += delta.content.call_id;
                        }
                        if (delta.content.name) {
                            process.stdout.write(delta.content.name);
                            tc.name += delta.content.name;
                        }
                        if (delta.content.input) {
                            if (!tc.input)
                                process.stdout.write(" ");
                            process.stdout.write(delta.content.input);
                            tc.input += delta.content.input;
                        }

                        break;
                    }

                    case "text":
                        process.stdout.write(delta.content.text);
                        (<iface.MessageContentText> contentPart!).text +=
                            delta.content.text;
                        break;

                    case "none":
                        // Introduced by our own system
                        break;

                    default:
                        throw new Error(`Unexpected delta type ${delta.content.type}`);
                }
            }
        }

    } catch (ex) {
        msg.role = "system";
        process.stdout.write(`\n\nERROR: ${ex}`);
        (<iface.MessageContent[]> msg.content).push({
            type: "text",
            text: `\n\nERROR: ${ex}`
        });

    }

    // End whatever we were in
    {
        const content = <iface.MessageContent[]> msg.content;
        if (content.length) {
            const lastPart = content[content.length-1];
            if (lastPart.type === "thinking")
                process.stdout.write("\n</think>\n");
            else if (lastPart.type === "tool_use")
                process.stdout.write("\n</tool>\n");
        }
    }

    process.stdout.write("\n\n");

    if (conv.inProgress) {
        let msg = conv.inProgress;
        delete conv.inProgress;

        if (api === "openai")
            msg = proc.dataFixup([msg], "openai")[0];

        conv.messages.push(msg);

        return true;
    }

    return false;
}


// Load in the conversation so far
let conv: iface.Conversation = {
    id: 0,
    messages: []
};
if (convFile) {
    let exists = false;
    try {
        await fs.access(convFile);
        exists = true;
    } catch (ex) {}
    if (exists)
        conv = JSON.parse(await fs.readFile(convFile, "utf8"));
}

// Add the prompt
if (typeof prompt === "string") {
    if (promptFile) {
        console.error("Specify only one of a prompt file or a prompt.");
        process.exit(1);
    }
    conv.messages.push({
        role: "user",
        content: prompt
    });

} else if (promptFile) {
    conv.messages.push({
        role: "user",
        content: await fs.readFile(promptFile, "utf8")
    });

}

// And do the actual AI
await complete(conv);
