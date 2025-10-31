// import { DEPTH_UPDATE, TICKER_UPDATE } from "./trade/events";
import {type RedisClientType, createClient } from "redis";
import type { WsMessage } from "./types/toWs";
import type { MessageToApi } from "./types/toApi";
import type { DbMessage } from "./types/dbMessage";

export class RedisManager {
    private client!: RedisClientType;
    private static instance: RedisManager;

    private constructor() {
        this.initialize();
    }
    private async initialize() {
        this.client = createClient();
        await this.client.connect();
    }

    public static getInstance(): RedisManager {
        if (!RedisManager.instance) {
            RedisManager.instance = new RedisManager();
        }
        return RedisManager.instance;
    }
    public pushMessage(message: DbMessage) {
        this.client.lPush("db_processor", JSON.stringify(message));
    }

    public publishMessage(channel: string, message: WsMessage) {
        this.client.publish(channel, JSON.stringify(message));
    }

    public sendToApi(clientId: string, message: MessageToApi) {
        this.client.publish(clientId, JSON.stringify(message));
    }
}