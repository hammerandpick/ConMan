"use strict";

const DEVICE_ID_STORAGE_KEY = "conman:device-id";
const DEVICE_NAME_STORAGE_KEY = "conman:device-name";
const MAX_ROOM_DATA_BYTES = 64 * 1024;
const MAX_DATA_CHANNEL_MESSAGE_BYTES = 64 * 1024;
const DATA_BATCH_TARGET_BYTES = 48 * 1024;
const DATA_COORDINATOR_HEARTBEAT_INTERVAL = 5 * 1000;
const DATA_COORDINATOR_TIMEOUT = 30 * 1000;
const ROOM_AUTOSAVE_INTERVAL = 5 * 60 * 1000;
const ROOM_AUTOSAVE_PREFIX = "conman:room-autosave:";
const SAVED_DATA_KEY = "conman:saved-data";
const LEGACY_ROOM_DATA_PREFIX = "conman:merged-data:";

class cConnectionManagerJSONData {
    constructor(connectionManager) {
        this.connectionManager = connectionManager;
    }

    saveRoomDataLocally() {
        const manager = this.connectionManager;
        if (!manager.roomCode) return;
        try {
            localStorage.setItem(`${ROOM_AUTOSAVE_PREFIX}${manager.roomCode}`, JSON.stringify({
                savedAt: Date.now(),
                data: manager.mergedRoomData
            }));
            manager.setStatusMessage("Room data was automatically saved on this device.", "info");
        } catch (error) {
            throw new Error(`Could not save room data in browser storage: ${error.message}`);
        }
    }

    validateSavedSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)
            || typeof snapshot.room !== "string"
            || typeof snapshot.savedAt !== "number" || !Number.isFinite(snapshot.savedAt) || snapshot.savedAt < 0) {
            throw new Error("Saved browser data has an invalid snapshot format.");
        }
        return {
            room: snapshot.room,
            savedAt: snapshot.savedAt,
            data: this.validateMergedData(snapshot.data),
            legacyKey: typeof snapshot.legacyKey === "string" ? snapshot.legacyKey : null,
            autoKey: typeof snapshot.autoKey === "string" ? snapshot.autoKey : null
        };
    }

    latestRecordTimestamp(data) {
        return data.reduce((latest, record) => latest === null || record.timestamp > latest ? record.timestamp : latest, null);
    }

    readSavedSnapshots() {
        const storedSnapshots = localStorage.getItem(SAVED_DATA_KEY);
        const snapshots = storedSnapshots === null ? [] : JSON.parse(storedSnapshots);
        if (!Array.isArray(snapshots)) {
            throw new Error("Saved browser data has an invalid snapshot list.");
        }
        const validatedSnapshots = snapshots.map(snapshot => this.validateSavedSnapshot(snapshot));
        const knownLegacyKeys = new Set(validatedSnapshots.map(snapshot => snapshot.legacyKey).filter(Boolean));
        const knownAutoKeys = new Set(validatedSnapshots.map(snapshot => snapshot.autoKey).filter(Boolean));
        const legacySnapshots = [];
        const autoSnapshots = [];

        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (!key) continue;
            if (key.startsWith(LEGACY_ROOM_DATA_PREFIX) && !knownLegacyKeys.has(key)) {
                const data = this.validateMergedData(JSON.parse(localStorage.getItem(key)));
                legacySnapshots.push({
                    room: key.slice(LEGACY_ROOM_DATA_PREFIX.length),
                    savedAt: this.latestRecordTimestamp(data) ?? 0,
                    data,
                    legacyKey: key
                });
            } else if (key.startsWith(ROOM_AUTOSAVE_PREFIX) && !knownAutoKeys.has(key)) {
                const autosave = JSON.parse(localStorage.getItem(key));
                if (!autosave || typeof autosave !== "object"
                    || typeof autosave.savedAt !== "number" || !Number.isFinite(autosave.savedAt) || autosave.savedAt < 0) {
                    throw new Error("An automatic browser save has an invalid snapshot format.");
                }
                autoSnapshots.push({
                    room: key.slice(ROOM_AUTOSAVE_PREFIX.length),
                    savedAt: autosave.savedAt,
                    data: this.validateMergedData(autosave.data),
                    autoKey: key
                });
            }
        }

        return [...validatedSnapshots, ...legacySnapshots, ...autoSnapshots].sort((a, b) => b.savedAt - a.savedAt);
    }

    loadLocalRoomData(code) {
        const autosave = localStorage.getItem(`${ROOM_AUTOSAVE_PREFIX}${code}`);
        if (autosave !== null) {
            const snapshot = JSON.parse(autosave);
            if (!snapshot || typeof snapshot !== "object"
                || typeof snapshot.savedAt !== "number" || !Number.isFinite(snapshot.savedAt) || snapshot.savedAt < 0) {
                throw new Error("The automatic save has an invalid snapshot format.");
            }
            return this.validateMergedData(snapshot.data);
        }

        const existing = this.readSavedSnapshots().find(snapshot => snapshot.room === code);
        return existing ? existing.data : [];
    }

    validateMergedData(data) {
        if (!Array.isArray(data)) {
            throw new Error("The imported JSON must be an array of merged data records.");
        }
        for (const record of data) {
            if (!record || typeof record !== "object" || Array.isArray(record)
                || typeof record.key !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(record.key)
                || typeof record.timestamp !== "number" || !Number.isFinite(record.timestamp) || record.timestamp < 0
                || !Object.prototype.hasOwnProperty.call(record, "value")) {
                throw new Error("Each record must have a valid key, non-negative numeric timestamp, and value.");
            }
        }
        if (this.getSerializedByteLength(data) > MAX_ROOM_DATA_BYTES) {
            throw new Error("Merged room data cannot exceed 64 KiB.");
        }
        return data;
    }

    getSerializedByteLength(value) {
        return new Blob([typeof value === "string" ? value : JSON.stringify(value)]).size;
    }

    mergeRoomData(updates) {
        const manager = this.connectionManager;
        this.validateMergedData(updates);
        const byKey = new Map(manager.mergedRoomData.map(record => [record.key, record]));
        let accepted = 0;
        for (const update of updates) {
            const existing = byKey.get(update.key);
            if (existing && update.timestamp <= existing.timestamp) continue;
            byKey.set(update.key, { key: update.key, timestamp: update.timestamp, value: update.value });
            accepted++;
        }

        const merged = [...byKey.values()];
        if (this.getSerializedByteLength(merged) > MAX_ROOM_DATA_BYTES) {
            throw new Error("Merged room data cannot exceed 64 KiB.");
        }
        if (accepted > 0) {
            manager.mergedRoomData = merged;
            if (manager.onRoomDataChanged) manager.onRoomDataChanged(merged);
        }
        return accepted;
    }

    parseImportData(text, allowSingleRecord = false) {
        const parsed = JSON.parse(text);
        return allowSingleRecord && !Array.isArray(parsed) ? [parsed] : parsed;
    }

    formatMergedData(data = this.connectionManager.mergedRoomData) {
        return JSON.stringify(data, null, 2);
    }

    saveMergedDataSnapshot(roomCode, data) {
        const snapshots = this.readSavedSnapshots().filter(snapshot => !snapshot.autoKey);
        const legacyKeys = snapshots.map(snapshot => snapshot.legacyKey).filter(Boolean);
        snapshots.push({
            room: roomCode,
            savedAt: Date.now(),
            data: this.validateMergedData(data)
        });
        snapshots.sort((a, b) => b.savedAt - a.savedAt);
        localStorage.setItem(SAVED_DATA_KEY, JSON.stringify(snapshots));
        for (const key of legacyKeys) localStorage.removeItem(key);
    }
}

class cConnectionManager {
    constructor() {
        this.roomCode = "";
        this.roomEpoch = 0;
        this.token = "";
        this.memberId = "";
        this.deviceId = "";
        this.deviceName = "";
        this.memberOrder = 0;
        this.pollCursor = 0;
        this.serverId = null;
        this.dataCoordinatorId = null;
        this.coordinatorLastHeartbeatAt = 0;
        this.coordinatorHeartbeatTimer = null;
        this.coordinatorHealthTimer = null;
        this.coordinatorFailoverPending = false;
        this.nextCoordinatorFailoverAttemptAt = 0;
        this.mergedRoomData = [];
        this.jsonData = new cConnectionManagerJSONData(this);
        this.members = new Map();
        this.localTracks = { audio: null, video: null };
        // connections
        this.peerConnections = new Map();

        //chat
        this.chatMessages = [];
        this.onNewChatMessage = null;
        //arrowfunctions
        this.onLegacyData = (updates) => {
            const accepted = this.jsonData.mergeRoomData(updates);
            if (accepted > 0 && this.memberId === this.getDataCoordinatorId()) {
                this.broadcastRoomDataState();
            }
        };

        this.onRoomDataChanged = null;
        this.onJsonDataStatus = null;
        this.onConnectionError = null;
        this.onDeviceIdentityError = null;
        this.onCoordinatorHeartbeat = null;
        this.onCoordinatorFailoverUpdated = null;
        this.loadRoomDataForEntry = code => this.jsonData.loadLocalRoomData(code);
        this.onRoomDataRestoreError = null;
        this.onRoomEntered = null;
        this.getParticipantLabel = id => {
            const member = this.members.get(id);
            return member ? `Device ${member.order}` : "Another device";
        };
        this.sendPeerMessage = null;
        this.getOpenPeerIds = null;
        this.createPeer = null;
        this.setupPeerDataChannel = null;
        this.lastCoordinatorHeartbeatSentAt = 0;
        this.roomAutosaveTimer = null;
        this.debug = true;
        this.status = [];
        this.onError = null;
    }
    
    async api(action, options = {}) {
        const headers = { Accept: "application/json" };
        if (this.token) headers.Authorization = `Bearer ${this.token}`;
        if (options.body) headers["Content-Type"] = "application/json";
        const response = await fetch(`api.php?action=${encodeURIComponent(action)}${options.query || ""}`, {
            method: options.method || "GET",
            headers,
            body: options.body ? JSON.stringify(options.body) : undefined,
            cache: "no-store"
        });
        const result = await response.json();

        if (!response.ok) {
            const error = new Error(result.error || "The server could not complete that request.");
            error.status = response.status;
            throw error;
        }

        if (this.roomCode && Array.isArray(result.legacyData) && this.onLegacyData) {
            try {
                this.onLegacyData(result.legacyData);
            } catch (error) {
                this.log(`Could not migrate data from the old server-stored room data: ${error.message}`, "warning");
            }
        }
        return result;
    }
    

    log(message, errLevel = "info", errNo = 0) {
        const entry = { textContent: message, errType: errLevel, errNo };
        this.status.push(entry);
        if (this.debug) console.log(`[${errLevel.toUpperCase()}] ${message}`);
    }

    async createRoom() {
        const result = await this.api("create", { method: "POST", body: {} });
        this.enterRoom(result);
        return result;
    }

    async joinRoom(roomCode) {
        const code = roomCode.trim().toUpperCase();
        if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
            throw new Error("Enter the 8-character room code.");
        }

        const result = await this.api("join", { method: "POST", body: { room: code } });
        this.enterRoom(result);
        return result;
    }

    createPersistentDeviceId() {
        if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
            throw new Error("This browser cannot securely create a persistent device ID.");
        }
        if (typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();

        const bytes = window.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    loadDeviceIdentity(order) {
        let id = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
        if (id === null) {
            id = this.createPersistentDeviceId();
            localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
            throw new Error("The saved device ID is invalid. Clear this browser's ConMan device data to create a new ID.");
        }

        let name = localStorage.getItem(DEVICE_NAME_STORAGE_KEY);
        if (name === null) {
            name = `Device ${order}`;
            try {
                localStorage.setItem(DEVICE_NAME_STORAGE_KEY, name);
            } catch (error) {
                throw new Error(`Could not save this device's name in browser storage: ${error.message}`);
            }
        }
        name = name.trim();
        if (name.length === 0 || name.length > 40) {
            throw new Error("The saved device name must be between 1 and 40 characters. Update it in the room menu.");
        }
        return { id, name };
    }

    saveDeviceName(value) {
        const name = value.trim();
        if (name.length === 0 || name.length > 40) {
            throw new Error("Enter a device name between 1 and 40 characters.");
        }
        localStorage.setItem(DEVICE_NAME_STORAGE_KEY, name);
        this.deviceName = name;
        return name;
    }

    startRoomAutosave() {
        this.stopRoomAutosave();
        this.jsonData.saveRoomDataLocally();
        this.roomAutosaveTimer = setInterval(() => this.jsonData.saveRoomDataLocally(), ROOM_AUTOSAVE_INTERVAL);
    }

    stopRoomAutosave() {
        if (this.roomAutosaveTimer !== null) {
            clearInterval(this.roomAutosaveTimer);
            this.roomAutosaveTimer = null;
        }
    }

    setStatusMessage(message, errLevel = "info", errNo = 0) {
        const entry = { textContent: message, errType: errLevel, errNo };
        this.status.push(entry);
        if (this.debug) console.log(`[${errLevel.toUpperCase()}] ${message}`);
    }

    enterRoom(result) {
        const identity = this.loadDeviceIdentity(result.memberOrder);
        this.roomEpoch++;
        this.roomCode = result.room;
        this.token = result.token;
        this.memberId = result.memberId;
        this.deviceId = identity.id;
        this.deviceName = identity.name;
        this.memberOrder = result.memberOrder;
        this.pollCursor = result.cursor;
        this.serverId = result.serverId || null;
        this.dataCoordinatorId = result.dataCoordinatorId || this.serverId || this.memberId;
        this.coordinatorLastHeartbeatAt = Date.now();
        this.lastCoordinatorHeartbeatSentAt = 0;
        this.mergedRoomData = [];
        this.members = new Map([[this.memberId, { id: this.memberId, order: this.memberOrder }]]);
        this.chatMessages = [];

        let roomData = [];
        try {
            if (this.loadRoomDataForEntry) {
                roomData = this.jsonData.validateMergedData(this.loadRoomDataForEntry(this.roomCode));
            }
        } catch (error) {
            if (!this.onRoomDataRestoreError) throw error;
            this.onRoomDataRestoreError(error);
        }

        this.mergedRoomData = roomData;
        if (Array.isArray(result.legacyData)) this.jsonData.mergeRoomData(result.legacyData);
        if (this.onRoomEntered) this.onRoomEntered();
    }

    getDataCoordinatorId() {
        if (this.dataCoordinatorId) return this.dataCoordinatorId;
        if (this.serverId && this.members.has(this.serverId)) return this.serverId;
        return this.getLowestOrderMemberId();
    }

    getLowestOrderMemberId() {
        let lowestOrderMember = null;
        for (const member of this.members.values()) {
            if (!lowestOrderMember || member.order < lowestOrderMember.order) lowestOrderMember = member;
        }
        return lowestOrderMember ? lowestOrderMember.id : null;
    }

    setDataCoordinator(coordinatorId) {
        const nextCoordinatorId = typeof coordinatorId === "string" ? coordinatorId : null;
        if (this.dataCoordinatorId === nextCoordinatorId) return;
        this.dataCoordinatorId = nextCoordinatorId;
        this.coordinatorLastHeartbeatAt = Date.now();
        this.lastCoordinatorHeartbeatSentAt = 0;
        this.coordinatorFailoverPending = false;
        this.nextCoordinatorFailoverAttemptAt = 0;
    }

    desiredMediaDirection(kind) {
        return this.localTracks[kind] ? "sendrecv" : "recvonly";
    }

    async syncPeerMedia(peer) {
        await Promise.all(["audio", "video"].map(async kind => {
            const transceiver = peer.transceivers[kind];
            await transceiver.sender.replaceTrack(this.localTracks[kind]);
            transceiver.direction = this.desiredMediaDirection(kind);
        }));
    }

    adoptRemoteTransceivers(peer) {
        const transceivers = peer.connection.getTransceivers();
        const audio = transceivers.find(transceiver => transceiver.mid !== null && transceiver.receiver.track.kind === "audio");
        const video = transceivers.find(transceiver => transceiver.mid !== null && transceiver.receiver.track.kind === "video");
        if (!audio || !video) {
            throw new Error("The browser did not negotiate the room's audio and video channels.");
        }
        peer.transceivers = { audio, video };
    }

    async startOffer(id, peer) {
        peer.offerPending = true;
        await this.createPendingOffer(id, peer);
    }

    async requestPeerNegotiation(id, peer) {
        if (this.memberOrder < this.members.get(id).order) {
            peer.offerPending = true;
            await this.createPendingOffer(id, peer);
            return;
        }
        await this.sendSignal(id, "renegotiate", {});
    }

    async createPendingOffer(id, peer) {
        if (!peer.offerPending || peer.offerInProgress || peer.connection.signalingState !== "stable") return;
        peer.offerPending = false;
        peer.offerInProgress = true;
        try {
            await this.syncPeerMedia(peer);
            const offer = await peer.connection.createOffer();
            await peer.connection.setLocalDescription(offer);
            await this.sendSignal(id, "offer", { sdp: offer.sdp });
        } finally {
            peer.offerInProgress = false;
        }
    }

    async sendSignal(to, type, payload) {
        await this.api("signal", {
            method: "POST",
            query: `&room=${encodeURIComponent(this.roomCode)}`,
            body: { to, type, payload }
        });
    }

    async handleSignal(signal) {
        const member = this.members.get(signal.from);
        if (!member) return;
        const peer = this.ensurePeer(member);

        if (signal.type === "offer" && member.order < this.memberOrder) {
            await peer.connection.setRemoteDescription({ type: "offer", sdp: signal.payload.sdp });
            this.adoptRemoteTransceivers(peer);
            await this.syncPeerMedia(peer);
            await this.flushCandidates(peer);
            const answer = await peer.connection.createAnswer();
            await peer.connection.setLocalDescription(answer);
            await this.sendSignal(member.id, "answer", { sdp: answer.sdp });
        } else if (signal.type === "answer" && member.order > this.memberOrder) {
            await peer.connection.setRemoteDescription({ type: "answer", sdp: signal.payload.sdp });
            await this.flushCandidates(peer);
            await this.createPendingOffer(member.id, peer);
        } else if (signal.type === "renegotiate" && member.order > this.memberOrder) {
            peer.offerPending = true;
            await this.createPendingOffer(member.id, peer);
        } else if (signal.type === "candidate") {
            if (peer.connection.remoteDescription) {
                await peer.connection.addIceCandidate(signal.payload);
            } else {
                peer.pendingCandidates.push(signal.payload);
            }
        }
    }

    async flushCandidates(peer) {
        while (peer.pendingCandidates.length) {
            await peer.connection.addIceCandidate(peer.pendingCandidates.shift());
        }
    }

    ensurePeer(member) {
        let peer = this.peerConnections.get(member.id);
        if (!peer) {
            if (!this.createPeer) throw new Error("Peer connection setup is not available.");
            peer = this.createPeer(member);
            if (this.memberOrder < member.order) {
                if (!this.setupPeerDataChannel) throw new Error("Peer data-channel setup is not available.");
                const channel = peer.connection.createDataChannel("messages");
                this.setupPeerDataChannel(member.id, channel);
                this.startOffer(member.id, peer).catch(error => {
                    if (this.onConnectionError) this.onConnectionError(error);
                });
            }
        }
        return peer;
    }

    startCoordinatorMonitoring() {
        this.stopCoordinatorMonitoring();
        this.broadcastCoordinatorHeartbeat();
        this.coordinatorHeartbeatTimer = setInterval(
            () => this.broadcastCoordinatorHeartbeat(),
            DATA_COORDINATOR_HEARTBEAT_INTERVAL
        );
        this.coordinatorHealthTimer = setInterval(() => this.checkCoordinatorHealth(), 1000);
    }

    stopCoordinatorMonitoring() {
        if (this.coordinatorHeartbeatTimer !== null) {
            clearInterval(this.coordinatorHeartbeatTimer);
            this.coordinatorHeartbeatTimer = null;
        }
        if (this.coordinatorHealthTimer !== null) {
            clearInterval(this.coordinatorHealthTimer);
            this.coordinatorHealthTimer = null;
        }
    }

    async checkCoordinatorHealth() {
        const coordinatorId = this.getDataCoordinatorId();
        if (!coordinatorId || coordinatorId === this.memberId) return;
        if (!this.coordinatorLastHeartbeatAt) this.coordinatorLastHeartbeatAt = Date.now();
        if (Date.now() - this.coordinatorLastHeartbeatAt < DATA_COORDINATOR_TIMEOUT
            || this.coordinatorFailoverPending || Date.now() < this.nextCoordinatorFailoverAttemptAt) return;

        this.coordinatorFailoverPending = true;
        try {
            const result = await this.api("coordinator-failover", {
                method: "POST",
                query: `&room=${encodeURIComponent(this.roomCode)}`,
                body: { coordinatorId }
            });
            const previousCoordinatorId = this.getDataCoordinatorId();
            this.setDataCoordinator(result.dataCoordinatorId || null);
            if (this.getDataCoordinatorId() === previousCoordinatorId) {
                this.coordinatorLastHeartbeatAt = Date.now();
                this.nextCoordinatorFailoverAttemptAt = Date.now() + 5000;
            } else {
                this.synchronizeRoomData();
            }
            if (this.onCoordinatorFailoverUpdated) this.onCoordinatorFailoverUpdated();
        } catch (error) {
            this.nextCoordinatorFailoverAttemptAt = Date.now() + 5000;
            if (this.onConnectionError) this.onConnectionError(error);
        } finally {
            this.coordinatorFailoverPending = false;
        }
    }

    handleDataChannelMessage(id, serializedMessage) {
        let message;
        try {
            message = JSON.parse(serializedMessage);
        } catch {
            throw new Error("Received an invalid message from another device.");
        }

        if (message.type !== "chat" && !this.serverId && typeof message.text === "string") {
            this.receiveChatMessage(id, message.text);
            return;
        }
        if (message.type !== "chat") {
            this.handleRoomDataChannelMessage(id, message);
            return;
        }
        if (typeof message.text !== "string" || message.text.length > 4000) {
            throw new Error("Received an invalid chat message.");
        }

        const senderId = message.senderId;
        if (!this.members.has(senderId)) {
            throw new Error("Received a chat message from an unknown device.");
        }
        if (this.serverId === this.memberId) {
            if (senderId !== id) throw new Error("A device sent a chat message for another device.");
            this.receiveChatMessage(senderId, message.text);
            this.relayChatMessage(senderId, message.text, id);
            return;
        }
        if (this.serverId && id !== this.serverId) return;
        if (!this.serverId && senderId !== id) {
            throw new Error("A device sent a chat message for another device.");
        }
        this.receiveChatMessage(senderId, message.text);
    }

    receiveChatMessage(senderId, text) {
        const message = {
            sender: senderId === this.memberId ? "You" : this.getParticipantLabel(senderId),
            text,
            own: senderId === this.memberId
        };
        this.chatMessages.push(message);
        if (this.onNewChatMessage) this.onNewChatMessage(this.chatMessages);
    }

    sendChatMessage(value) {
        const text = value.trim();
        if (!text) return { sent: 0, expectedRecipients: 0 };
        if (text.length > 4000) throw new Error("Chat messages cannot exceed 4000 characters.");

        const connectedPeerIds = this.getOpenPeerIds ? this.getOpenPeerIds() : [];
        const targetPeerIds = this.serverId && this.serverId !== this.memberId
            ? connectedPeerIds.filter(id => id === this.serverId)
            : connectedPeerIds;
        if (targetPeerIds.length === 0) return { sent: 0, expectedRecipients: 0 };

        const payload = JSON.stringify({ type: "chat", senderId: this.memberId, text });
        let sent = 0;
        for (const id of targetPeerIds) {
            try {
                this.sendPeerMessage(id, payload);
                sent++;
            } catch {
                continue;
            }
        }

        const expectedRecipients = this.serverId === this.memberId
            ? this.members.size - 1
            : targetPeerIds.length;
        if (sent > 0) this.receiveChatMessage(this.memberId, text);
        if (sent === 0 && this.onConnectionError) {
            this.onConnectionError(new Error("Message could not be sent to any device."));
        } else if (sent < expectedRecipients && this.onConnectionError) {
            this.onConnectionError(new Error(`Message sent to ${sent} of ${expectedRecipients} other devices.`));
        }
        return { sent, expectedRecipients };
    }

    relayChatMessage(senderId, text, excludedMemberId) {
        const recipients = [...this.members.keys()].filter(id => id !== this.memberId && id !== excludedMemberId);
        const payload = JSON.stringify({ type: "chat", senderId, text });
        let sent = 0;
        for (const id of recipients) {
            try {
                this.sendPeerMessage(id, payload);
                sent++;
            } catch {
                continue;
            }
        }
        if (sent < recipients.length && this.onConnectionError) {
            this.onConnectionError(new Error(`Chat relay reached ${sent} of ${recipients.length} other devices.`));
        }
    }

    sendRoomDataMessage(id, message) {
        const serialized = JSON.stringify(message);
        if (this.jsonData.getSerializedByteLength(serialized) > MAX_DATA_CHANNEL_MESSAGE_BYTES) {
            throw new Error("The JSON data message is too large to send.");
        }
        if (!this.sendPeerMessage) throw new Error("Room data transport is not available.");
        this.sendPeerMessage(id, serialized);
    }

    splitDataRecords(records, messageType, fieldName) {
        const batches = [];
        let batch = [];
        for (const record of records) {
            const nextBatch = [...batch, record];
            const message = { type: messageType, senderId: this.memberId, [fieldName]: nextBatch };
            if (this.jsonData.getSerializedByteLength(message) > DATA_BATCH_TARGET_BYTES && batch.length > 0) {
                batches.push(batch);
                batch = [record];
            } else {
                batch = nextBatch;
            }
            const singleMessage = { type: messageType, senderId: this.memberId, [fieldName]: batch };
            if (this.jsonData.getSerializedByteLength(singleMessage) > MAX_DATA_CHANNEL_MESSAGE_BYTES) {
                throw new Error("A JSON data record is too large to send to the other devices.");
            }
        }
        if (batch.length > 0 || batches.length === 0) batches.push(batch);
        return batches;
    }

    sendRoomDataState(id) {
        const batches = this.splitDataRecords(this.mergedRoomData, "room-data-state", "records");
        for (const records of batches) {
            this.sendRoomDataMessage(id, { type: "room-data-state", senderId: this.memberId, records });
        }
    }

    sendRoomDataUpdates(id, updates) {
        const batches = this.splitDataRecords(updates, "room-data-update", "updates");
        for (const batch of batches) {
            this.sendRoomDataMessage(id, { type: "room-data-update", senderId: this.memberId, updates: batch });
        }
    }

    synchronizeRoomDataWithPeer(id) {
        const coordinatorId = this.getDataCoordinatorId();
        if (!coordinatorId || (this.memberId !== coordinatorId && id !== coordinatorId)) return;
        try {
            this.sendRoomDataMessage(id, { type: "room-data-sync-request", senderId: this.memberId });
            this.sendRoomDataState(id);
        } catch (error) {
            if (this.onConnectionError) this.onConnectionError(error);
        }
    }

    synchronizeRoomData() {
        const coordinatorId = this.getDataCoordinatorId();
        if (!coordinatorId || !this.getOpenPeerIds) return;
        for (const id of this.getOpenPeerIds()) {
            if (id === this.memberId || (this.memberId !== coordinatorId && id !== coordinatorId)) continue;
            try {
                this.sendRoomDataMessage(id, { type: "room-data-sync-request", senderId: this.memberId });
                this.sendRoomDataState(id);
            } catch (error) {
                if (this.onConnectionError) this.onConnectionError(error);
            }
        }
    }

    broadcastRoomDataState() {
        if (!this.getOpenPeerIds) return;
        for (const id of this.getOpenPeerIds()) {
            if (id === this.memberId) continue;
            try {
                this.sendRoomDataState(id);
            } catch (error) {
                if (this.onConnectionError) this.onConnectionError(error);
            }
        }
    }

    handleRoomDataChannelMessage(id, message) {
        if (!this.members.has(id) || message.senderId !== id) {
            throw new Error("Received JSON data from an unknown device.");
        }
        const coordinatorId = this.getDataCoordinatorId();
        if (message.type === "room-data-heartbeat") {
            if (id === coordinatorId) {
                this.coordinatorLastHeartbeatAt = Date.now();
                if (this.onCoordinatorHeartbeat) this.onCoordinatorHeartbeat(this.coordinatorLastHeartbeatAt);
            }
        } else if (message.type === "room-data-sync-request") {
            if (this.memberId === coordinatorId || id === coordinatorId) this.sendRoomDataState(id);
        } else if (message.type === "room-data-state") {
            const records = this.jsonData.validateMergedData(message.records);
            if (this.memberId === coordinatorId) {
                if (this.jsonData.mergeRoomData(records) > 0) this.broadcastRoomDataState();
                else this.sendRoomDataState(id);
            } else if (id === coordinatorId) {
                this.jsonData.mergeRoomData(records);
            } else {
                throw new Error("Received merged JSON data from a non-coordinator device.");
            }
        } else if (message.type === "room-data-update") {
            if (this.memberId !== coordinatorId) throw new Error("A JSON update was sent to a non-coordinator device.");
            const accepted = this.jsonData.mergeRoomData(message.updates);
            if (accepted > 0) this.broadcastRoomDataState();
            this.sendRoomDataMessage(id, { type: "room-data-ack", senderId: this.memberId, accepted });
        } else if (message.type === "room-data-ack") {
            if (id !== coordinatorId || !Number.isInteger(message.accepted) || message.accepted < 0) {
                throw new Error("Received an invalid JSON data acknowledgement.");
            }
            if (this.onJsonDataStatus) {
                this.onJsonDataStatus("The coordinator processed this data batch; the merged room data is shown above.");
            }
        } else {
            throw new Error("Received an unknown data-sharing message.");
        }
    }

    importRoomData(data) {
        const records = this.jsonData.validateMergedData(data);
        if (records.length === 0) return "No records to import; room data was not changed.";

        const coordinatorId = this.getDataCoordinatorId();
        if (!coordinatorId) throw new Error("There is no available device to merge room data.");
        if (coordinatorId === this.memberId) {
            const accepted = this.jsonData.mergeRoomData(records);
            if (accepted > 0) this.broadcastRoomDataState();
            return accepted > 0
                ? `Merged ${accepted} new or newer ${accepted === 1 ? "record" : "records"} on this device.`
                : "No imported records were newer than the room data.";
        }

        this.sendRoomDataUpdates(coordinatorId, records);
        const label = this.getParticipantLabel(coordinatorId);
        return `Sent ${records.length} ${records.length === 1 ? "record" : "records"} to ${label} for merging.`;
    }

    publishDeviceIdentity() {
        if (!this.roomCode || !this.memberId || !this.deviceId || !this.deviceName) return false;
        const key = `device:${this.deviceId}`;
        const existing = this.mergedRoomData.find(record => record.key === key);
        if (existing && existing.value && existing.value.id === this.deviceId && existing.value.name === this.deviceName) {
            return true;
        }

        const updates = [{
            key,
            timestamp: Math.max(Date.now(), existing ? existing.timestamp + 1 : 0),
            value: { id: this.deviceId, name: this.deviceName }
        }];
        const coordinatorId = this.getDataCoordinatorId();
        if (!coordinatorId) return false;
        try {
            if (coordinatorId === this.memberId) {
                const accepted = this.jsonData.mergeRoomData(updates);
                if (accepted > 0) this.broadcastRoomDataState();
                return true;
            }
            this.sendRoomDataUpdates(coordinatorId, updates);
            return true;
        } catch (error) {
            if (this.onDeviceIdentityError) this.onDeviceIdentityError(error);
            return false;
        }
    }

    broadcastCoordinatorHeartbeat() {
        if (this.getDataCoordinatorId() !== this.memberId || !this.getOpenPeerIds) return;
        const now = Date.now();
        if (now - this.lastCoordinatorHeartbeatSentAt < DATA_COORDINATOR_HEARTBEAT_INTERVAL) return;
        this.lastCoordinatorHeartbeatSentAt = now;
        this.coordinatorLastHeartbeatAt = now;
        for (const id of this.getOpenPeerIds()) {
            try {
                this.sendRoomDataMessage(id, { type: "room-data-heartbeat", senderId: this.memberId });
            } catch (error) {
                if (this.onConnectionError) this.onConnectionError(error);
            }
        }
    }

    async leaveRoom() {
        this.jsonData.saveRoomDataLocally();
        this.stopRoomAutosave();
        this.roomCode = "";
        this.token = "";
        this.memberId = "";
        this.deviceId = "";
        this.deviceName = "";
        this.memberOrder = 0;
        this.pollCursor = 0;
        this.serverId = null;
        this.dataCoordinatorId = null;
        this.coordinatorLastHeartbeatAt = 0;
        this.mergedRoomData = [];
        this.members.clear();
        this.chatMessages = [];
        this.roomEpoch++;
    }
}
