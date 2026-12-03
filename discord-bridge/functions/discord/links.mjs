import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import Logger from "@hackthedev/terminal-logger";

const LINKS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "links.json");

let links = loadLinks();

function loadLinks() {
    try {
        const stored = JSON.parse(fs.readFileSync(LINKS_PATH, "utf8"));
        return stored && typeof stored === "object" ? stored : {};
    } catch {
        return {};
    }
}

function saveLinks() {
    try {
        fs.writeFileSync(LINKS_PATH, JSON.stringify(links, null, 2));
    } catch (error) {
        Logger.warn(`[discord-bridge] Could not save links.json: ${error.message}`);
    }
}

export function linkAccounts(discordUser, memberId) {
    unlinkMember(memberId, false);

    links[String(discordUser.id)] = {
        memberId: String(memberId),
        username: String(discordUser.globalName ?? discordUser.username ?? "Unknown").slice(0, 80),
        avatar: discordUser.displayAvatarURL?.({size: 256}) ?? null
    };
    saveLinks();
}

export function getLinkedMemberId(discordUserId) {
    return links[String(discordUserId)]?.memberId ?? null;
}

export function getLinkedProfile(memberId) {
    const entry = Object.entries(links).find(([, link]) => link.memberId === String(memberId));
    return entry ? {discordUserId: entry[0], username: entry[1].username, avatar: entry[1].avatar} : null;
}

export function unlinkMember(memberId, save = true) {
    let removed = false;
    for (const [discordUserId, link] of Object.entries(links)) {
        if (link.memberId !== String(memberId)) continue;
        delete links[discordUserId];
        removed = true;
    }

    if (removed && save) saveLinks();
    return removed;
}
