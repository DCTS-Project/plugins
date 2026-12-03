
import {
    fetchDiscordChannelMessages,
    sendDiscordMessage,
    syncDeletedDiscordMessages
} from "../../functions/discord/server-chat.mjs";
import {emitToChannelViewers, validateMemberId} from "../../../../modules/functions/main.mjs";
import {Clock} from "../../../../modules/functions/clock.mjs";
import {hasPermission, resolveChannelById} from "../../../../modules/functions/chat/main.mjs";
import {getSavedChatMessage} from "../../../../modules/functions/io.mjs";
import {sendDiscordEmbed} from "../../functions/discord/account.mjs";
import DCTS from "../../../../sdk/v1/backend/dcts_sdk.mjs";
import {serverconfig} from "../../../../modules/functions/init/config.mjs";
import {getDefaultGroupIcon} from "../../../../modules/sockets/getServerInfo.mjs";
import {getChatMessageById} from "../../../../modules/functions/mysql/helper.mjs";
import {isMemberMuted} from "../../../../modules/functions/mute-system/helpers.mjs";
import {getLinkedProfile, linkAccounts, unlinkMember} from "../../functions/discord/links.mjs";

const DISCORD_MESSAGE_LIMIT = 2000;
const LINK_REQUEST_LIFETIME = 5 * 60 * 1000;
const pendingLinkRequests = new Map();

function getDiscordChannel(channelId) {
    const channel = resolveChannelById(channelId);
    return channel?.type === "discord_text" ? channel : null;
}

function getExternalUrl(url) {
    try {
        return url ? DCTS.Tools.Media.getExternalUrl(url) : null;
    } catch {
        return null;
    }
}

function hasPendingLinkRequest(memberId, target) {
    const now = Date.now();
    for (const [key, request] of pendingLinkRequests) {
        if (request.expires < now) pendingLinkRequests.delete(key);
    }

    return [...pendingLinkRequests.values()].some(request => request.memberId === memberId || request.target === target);
}


let ioInstance = null;

export function initializeSocketIO(io) {
    ioInstance = io;
}

export async function emitNewMessage(message) {
    if (!ioInstance) throw new Error("Socket.IO is not initialized");

    await emitToChannelViewers(message.channel ?? message.room, "messageCreate", message);
}

export async function emitEditedMessage(message) {
    if (!ioInstance) throw new Error("Socket.IO is not initialized");

    await emitToChannelViewers(message.channel ?? message.room, "messageEdited", message);
}

export async function emitDeletedMessage(message) {
    if (!ioInstance) throw new Error("Socket.IO is not initialized");

    await emitToChannelViewers(message.channel, "receiveDeleteMessage", message.messageId);
}


export default (io, socket) => {

    socket.on('getChatlog', async function (member, response) {
        if (await validateMemberId(member?.id, socket,  member?.token) === true) {

            if(!member?.channelId) return response({ error: "Missing channel id"})

            let channel = getDiscordChannel(member?.channelId);
            if(!channel) return;
            if(!await hasPermission(member.id, ["viewChannel", "viewChannelHistory"], channel.id, "all")) return;

            let messages  = await getSavedChatMessage(member.channelId, member?.index);
            messages.filter(message => message?.type === "discord_message");
            await syncDeletedDiscordMessages(member.channelId, messages)
        }
    });

    socket.on('sendDiscordMessage', async (member, response) => {
        if (await validateMemberId(member?.id, socket, member?.token) === true) {

            let payload = member?.message;
            if(typeof payload?.message !== "string" || payload.message.trim().length === 0) return response({ error: "No message set" })

            let channel = getDiscordChannel(payload?.room);
            if(!channel) return response({ error: "Not a discord channel" })

            if(!await hasPermission(member.id, ["sendMessages", "viewChannel"], channel.id, "all")){
                return response({ error: "You're not allowed to send messages in this channel" })
            }

            if((await isMemberMuted(member.id))?.timestamp) return response({ error: "You're muted" })

            let editedMsgId = payload?.editedMsgId != null ? String(payload.editedMsgId) : null;
            if(editedMsgId){
                let original = (await getChatMessageById(editedMsgId))?.[0];
                if(!original || String(original.authorId) !== String(member.id) || String(original.room) !== String(channel.id)){
                    return response({ error: "You can't edit this message" })
                }
            }

            try{
                await sendDiscordMessage({
                    room: String(channel.id),
                    message: payload.message.substring(0, DISCORD_MESSAGE_LIMIT),
                    editedMsgId,
                    author: { id: member.id }
                });
            }
            catch(error){
                return response({ error: "Could not send the message to discord" })
            }

            response({ error: null });
        }
    });

    socket.on('getChannelMessages', async (member, response) => {
        if (await validateMemberId(member?.id, socket, member?.token) === true) {

            if(!member?.channelId) return response({ error: "No channel id set" })

            let channel = getDiscordChannel(member.channelId);
            if(!channel) return response({ error: "Not a discord channel" })

            if(!await hasPermission(member.id, ["viewChannel", "viewChannelHistory"], channel.id, "all")){
                return response({ error: "You're not allowed to view this channel" })
            }

            let messageResult = await fetchDiscordChannelMessages(member.channelId, member?.messageId ?? null);
            if(messageResult !== null){
                return response({ error: null });
            }

            // some cool code here ;)
            response({ error: "Error fetching discord channel messages" });
        }
    })

    socket.on('linkDiscordAccount', async (member, response) => {
        if (await validateMemberId(member?.id, socket, member?.token) === true) {
            if(!member?.target) return response({ error: "No discord member id set" })

            let target = String(member.target);
            if(serverconfig.servermembers[target]?.type !== "discord_user") return response({ error: "This is not a discord member" })
            if(hasPendingLinkRequest(member.id, target)) return response({ error: "There is already a pending link request" })

            let memberId = String(member.id);
            let memberName = String(serverconfig.servermembers[memberId]?.name ?? "Unknown");
            let requestId = crypto.randomUUID();
            pendingLinkRequests.set(requestId, { memberId, target, expires: Date.now() + LINK_REQUEST_LIFETIME });

            let serverBanner = serverconfig.serverinfo?.home?.banner_url;
            let serverName = serverconfig.serverinfo?.home?.title ?? serverconfig.serverinfo?.name ?? "DCTS";
            let serverIcon = getDefaultGroupIcon()

            let result = await sendDiscordEmbed(target, {
                title: `${serverName}`,
                description: `
                __**Link your DCTS account**__\n
                ${memberName} _(${memberId})_ wants to link with your discord account.\n
                If this is not you ignore this message.`,
                color: 0xFFFFFF,
                image: getExternalUrl(serverBanner),
                thumbnail: getExternalUrl(serverIcon),
                timeout: LINK_REQUEST_LIFETIME,
                buttons: [
                    {
                        text: "Link",
                        color: "Success",
                        callback: async (interaction) => {
                            if(String(interaction.user?.id) !== target || !pendingLinkRequests.delete(requestId)){
                                return await interaction.reply({
                                    content: "This link request is no longer valid.",
                                    ephemeral: true
                                });
                            }

                            linkAccounts(interaction.user, memberId);
                            await interaction.reply({
                                content: "Verified!",
                                ephemeral: true
                            });
                        }
                    },
                    {
                        text: "Cancel",
                        color: "Danger",
                        callback: async (interaction) => {
                            if(String(interaction.user?.id) === target) pendingLinkRequests.delete(requestId);
                            await interaction.reply({
                                content: "Cancelled.",
                                ephemeral: true
                            });
                        }
                    }
                ]
            });

            if(!result){
                pendingLinkRequests.delete(requestId);
                return response({ error: "Cant send embed! Are your DMs on?" });
            }

            response({ error: null });
        }
    });

    socket.on('getDiscordLink', async (member, response) => {
        if (await validateMemberId(member?.id, socket, member?.token) === true) {
            let profile = getLinkedProfile(member.id);
            response({ error: null, linked: profile !== null, discordUserId: profile?.discordUserId ?? null, username: profile?.username ?? null });
        }
    });

    socket.on('unlinkDiscordAccount', async (member, response) => {
        if (await validateMemberId(member?.id, socket, member?.token) === true) {
            response({ error: null, unlinked: unlinkMember(member.id) });
        }
    });
};