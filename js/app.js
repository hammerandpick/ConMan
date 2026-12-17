"use strict";

const welcome = document.querySelector("#welcome");
const connection = document.querySelector("#connection");
const roomMenu = document.querySelector("#room-menu");
const entryError = document.querySelector("#entry-error");
const connectionError = document.querySelector("#connection-error");
const connectionStatus = document.querySelector("#connection-status");
const participantList = document.querySelector("#participant-list");
const mediaGrid = document.querySelector("#media-grid");
const mainTablePlaceholder = document.querySelector("#main-table-placeholder");
const mainTableImage = document.querySelector("#main-table-image");
const audioPlayback = document.querySelector("#audio-playback");
const toggleAudioButton = document.querySelector("#toggle-audio");
const toggleVideoButton = document.querySelector("#toggle-video");
const roomQr = document.querySelector("#room-qr");
const inviteLink = document.querySelector("#invite-link");
const inviteWarning = document.querySelector("#invite-warning");
const roomCodeInput = document.querySelector("#room-code");
const roomCodeDisplay = document.querySelector("#room-code-display");
const messages = document.querySelector("#messages");
const messageInput = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-message");
const serverStatus = document.querySelector("#server-status");
const serverButton = document.querySelector("#toggle-server");
const deviceIdentityForm = document.querySelector("#device-identity-form");
const deviceNameInput = document.querySelector("#device-name");
const deviceIdDisplay = document.querySelector("#device-id-display");
const deviceIdentityStatus = document.querySelector("#device-identity-status");
const deviceIdentityError = document.querySelector("#device-identity-error");
const jsonDataForm = document.querySelector("#json-data-form");
const jsonDataInput = document.querySelector("#json-data-input");
const jsonDataOutput = document.querySelector("#json-data-output");
const jsonDataError = document.querySelector("#json-data-error");
const jsonDataStatus = document.querySelector("#json-data-status");
const savedJsonHistory = document.querySelector("#saved-json-history");
const savedJsonList = document.querySelector("#saved-json-list");
const importJsonFile = document.querySelector("#import-json-file");
const statusBar = document.querySelector("#status-bar");

const DATA_COORDINATOR_TIMEOUT = 30 * 1000;

const peerConnections = new Map();
const localTracks = { audio: null, video: null };
const localMediaPending = new Set();
const remoteMuted = new Set();
const mediaTiles = new Map();

let polling = false;
let coordinatorLastHeartbeatAt = 0;
let coordinatorHeartbeatTimer = null;
let coordinatorHealthTimer = null;
let coordinatorFailoverPending = false;
let nextCoordinatorFailoverAttemptAt = 0;
let localMediaStream = null;
let roomEpoch = 0;
let myConManClass = new cmClass();

myConManClass.onRoomDataChanged = data => {
    /*
    * Room Data has changed, either from a local change or from a remote change. Update the UI.
    */
    renderRoomData(data);
};

myConManClass.onJsonDataStatus = message => {
    jsonDataStatus.textContent = message;
};
myConManClass.onConnectionError = showConnectionError;
myConManClass.onDeviceIdentityError = error => {
    showError(deviceIdentityError, `Could not share this device's identity: ${error.message}`);
};
myConManClass.onCoordinatorHeartbeat = timestamp => {
    coordinatorLastHeartbeatAt = timestamp;
};
myConManClass.loadRoomDataForEntry = myConManClass.loadLocalRoomData;
myConManClass.onRoomDataRestoreError = error => {
    showError(jsonDataError, `Could not restore data saved on this device: ${error.message}`);
};
myConManClass.onRoomEntered = handleRoomEntered;
myConManClass.sendPeerMessage = (id, serializedMessage) => {
    const peer = peerConnections.get(id);
    if (!peer || !peer.channel || peer.channel.readyState !== "open") {
        throw new Error(`${myConManClass.getParticipantLabel(id)} is not connected for data sharing.`);
    }
    peer.channel.send(serializedMessage);
};
myConManClass.getOpenPeerIds = () => [...peerConnections]
    .filter(([, peer]) => peer.channel && peer.channel.readyState === "open")
    .map(([id]) => id);

function showError(element, message) {
    element.textContent = message;
    element.hidden = false;
}

function clearError(element) {
    element.textContent = "";
    element.hidden = true;
}

async function joinRoom(event) {
    event.preventDefault();
    clearError(entryError);
    try {
        await myConManClass.joinRoom(roomCodeInput.value);
    } catch (error) {
        showError(entryError, error.message);
    }
}

async function createRoom() {
    clearError(entryError);
    try {
        await myConManClass.createRoom();
    } catch (error) {
        showError(entryError, error.message);
    }
}

function handleRoomEntered() {
    coordinatorLastHeartbeatAt = myConManClass.coordinatorLastHeartbeatAt;
    roomEpoch = myConManClass.roomEpoch;

    messages.replaceChildren();
    renderRoomData(myConManClass.mergedRoomData);
    jsonDataInput.value = "";
    peerConnections.clear();
    remoteMuted.clear();
    mediaTiles.clear();
    mediaGrid.replaceChildren();
    audioPlayback.replaceChildren();
    roomCodeDisplay.textContent = myConManClass.roomCode;
    deviceIdDisplay.textContent = myConManClass.deviceId;
    deviceNameInput.value = myConManClass.deviceName;
    deviceIdentityStatus.textContent = "";
    clearError(deviceIdentityError);
    renderRoomInvite();
    document.querySelector("#room-title").textContent = "Waiting for devices";
    welcome.hidden = true;
    connection.hidden = false;
    document.querySelector(".shell").classList.add("has-room");
    renderMediaTiles();
    renderParticipants();
    updateServerControls();
    updateMediaControls();
    updateConnectionStatus();
    polling = true;
    myConManClass.startRoomAutosave();
    startCoordinatorMonitoring();
    pollLoop();
}

function renderRoomInvite() {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", myConManClass.roomCode);
    inviteLink.href = url.href;
    inviteLink.textContent = url.href;
    clearError(inviteWarning);

    try {
        window.renderRoomQr(roomQr, url.href);
        roomQr.setAttribute("aria-label", `QR code to join room ${myConManClass.roomCode}`);
    } catch (error) {
        showError(inviteWarning, error.message);
    }

    const hostname = window.location.hostname.toLowerCase();
    const isLoopback = hostname === "localhost" || hostname === "::1" || hostname === "[::1]" || hostname.startsWith("127.");
    if (isLoopback) {
        showError(inviteWarning, "This address uses localhost and cannot be reached from your phone. Open ConMan using a network-accessible address before scanning.");
    } else if (window.location.protocol !== "https:") {
        showError(inviteWarning, "Use HTTPS on mobile browsers to ensure WebRTC and future audio/video features are available.");
    }
}

function renderParticipants() {
    participantList.replaceChildren();
    for (const member of myConManClass.members.values()) {
        const item = document.createElement("li");
        const details = document.createElement("div");
        const label = document.createElement("span");
        const status = document.createElement("span");
        const muteButton = document.createElement("button");
        const isCurrentMember = member.id === myConManClass.memberId;
        const isServer = member.id === myConManClass.serverId;
        const peer = peerConnections.get(member.id);
        const connected = peer && peer.channel && peer.channel.readyState === "open";

        details.className = "participant-details";
        label.textContent = isCurrentMember ? `You · Device ${member.order}` : myConManClass.getParticipantLabel(member.id);
        const memberStatus = isCurrentMember ? (myConManClass.memberOrder === 1 ? "Room owner" : "You") : (connected ? "Connected" : "Connecting");
        status.textContent = isServer ? `${memberStatus} · Server` : memberStatus;
        status.className = `participant-status${connected ? " is-connected" : ""}`;
        details.append(label, status);
        muteButton.type = "button";
        muteButton.className = "button button-quiet participant-mute";
        if (isCurrentMember) {
            const microphoneOn = localTracks.audio !== null;
            muteButton.textContent = microphoneOn ? "Mute mic" : "Enable mic";
            muteButton.setAttribute("aria-label", microphoneOn ? "Mute your microphone" : "Enable your microphone");
            muteButton.setAttribute("aria-pressed", String(microphoneOn));
            muteButton.disabled = localMediaPending.has("audio");
            muteButton.addEventListener("click", () => toggleLocalMedia("audio"));
        } else {
            const isMuted = remoteMuted.has(member.id);
            muteButton.textContent = isMuted ? "Unmute" : "Mute";
            muteButton.setAttribute("aria-label", `${isMuted ? "Unmute" : "Mute"} audio from ${myConManClass.getParticipantLabel(member.id)}`);
            muteButton.setAttribute("aria-pressed", String(isMuted));
            muteButton.addEventListener("click", () => toggleRemoteAudio(member.id));
        }
        item.append(details, muteButton);
        participantList.append(item);
    }
}

function updateServerControls() {
    const dataCoordinatorId = myConManClass.getDataCoordinatorId();
    const coordinatorDescription = dataCoordinatorId
        ? `${myConManClass.getParticipantLabel(dataCoordinatorId)} merges shared JSON data${dataCoordinatorId !== (myConManClass.serverId || myConManClass.getLowestOrderMemberId()) ? " after automatic failover" : ""}.`
        : "No device is currently available to merge shared JSON data.";
    if (!myConManClass.serverId) {
        serverStatus.textContent = `No Server is selected. Chat is sent directly; ${coordinatorDescription}`;
    } else if (myConManClass.serverId === myConManClass.memberId) {
        serverStatus.textContent = `This device is the Server and relays chat; ${coordinatorDescription}`;
    } else {
        serverStatus.textContent = `${myConManClass.getParticipantLabel(myConManClass.serverId)} is the Server and relays chat; ${coordinatorDescription}`;
    }
    serverButton.textContent = myConManClass.serverId === myConManClass.memberId ? "Stop being Server" : "Make this device the Server";
    serverButton.disabled = myConManClass.serverId !== null && myConManClass.serverId !== myConManClass.memberId;
}

async function setServerRole() {
    const previousCoordinatorId = myConManClass.getDataCoordinatorId();
    const enabled = myConManClass.serverId !== myConManClass.memberId;
    serverButton.disabled = true;
    try {
        const result = await myConManClass.api("server", {
            method: "POST",
            query: `&room=${encodeURIComponent(myConManClass.roomCode)}`,
            body: { enabled }
        });
        myConManClass.serverId = result.serverId || null;
        updateDataCoordinator(result.dataCoordinatorId || myConManClass.serverId || myConManClass.getLowestOrderMemberId());
        updateServerControls();
        renderParticipants();
        updateConnectionStatus();
        if (myConManClass.getDataCoordinatorId() !== previousCoordinatorId) {
            coordinatorLastHeartbeatAt = Date.now();
            myConManClass.synchronizeRoomData();
        }
    } catch (error) {
        showConnectionError(error);
    } finally {
        updateServerControls();
    }
}

function updateMediaControls() {
    const controls = [
        { button: toggleAudioButton, kind: "audio", label: "microphone" },
        { button: toggleVideoButton, kind: "video", label: "camera" }
    ];
    for (const { button, kind, label } of controls) {
        const active = localTracks[kind] !== null;
        button.textContent = active ? `Turn ${label} off` : `Enable ${label}`;
        button.setAttribute("aria-pressed", String(active));
        button.disabled = localMediaPending.has(kind);
    }
}

function desiredMediaDirection(kind) {
    return localTracks[kind] ? "sendrecv" : "recvonly";
}

function updateMediaTile(id, stream) {
    let tile = mediaTiles.get(id);
    const videoTrack = stream && stream.getVideoTracks().find(track => track.readyState === "live");
    if (!videoTrack) {
        if (tile) {
            tile.figure.remove();
            mediaTiles.delete(id);
        }
        return false;
    }
    if (!tile) {
        const figure = document.createElement("figure");
        const video = document.createElement("video");
        const caption = document.createElement("figcaption");
        figure.className = "video-tile";
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        caption.className = "video-tile-caption";
        figure.append(video, caption);
        mediaGrid.append(figure);
        tile = { figure, video, caption };
        mediaTiles.set(id, tile);
    }
    if (tile.video.srcObject !== stream) tile.video.srcObject = stream;
    tile.caption.textContent = id === myConManClass.memberId ? "You" : myConManClass.getParticipantLabel(id);
    return true;
}

function renderMediaTiles() {
    let hasVideo = false;
    for (const member of myConManClass.members.values()) {
        const isLocal = member.id === myConManClass.memberId;
        const peer = peerConnections.get(member.id);
        const stream = isLocal ? localMediaStream : peer ? peer.remoteStream : null;

        if (!isLocal && peer) {
            if (!peer.audioElement) {
                peer.audioElement = document.createElement("audio");
                peer.audioElement.autoplay = true;
                peer.audioElement.muted = true;
                audioPlayback.append(peer.audioElement);
            }
            peer.audioElement.muted = remoteMuted.has(member.id);
            if (peer.audioElement.srcObject !== stream) {
                peer.audioElement.srcObject = stream;
                if (!peer.audioElement.muted && stream && stream.getAudioTracks().length > 0) {
                    peer.audioElement.play().catch(showConnectionError);
                }
            }
        }
        hasVideo = updateMediaTile(member.id, stream) || hasVideo;
    }

    for (const [id, tile] of mediaTiles) {
        if (!myConManClass.members.has(id)) {
            tile.figure.remove();
            mediaTiles.delete(id);
        }
    }
    mainTablePlaceholder.hidden = hasVideo || !mainTableImage.hidden;
}

function toggleRemoteAudio(id) {
    if (remoteMuted.has(id)) {
        remoteMuted.delete(id);
    } else {
        remoteMuted.add(id);
    }
    const peer = peerConnections.get(id);
    if (peer && peer.audioElement) {
        peer.audioElement.muted = remoteMuted.has(id);
        if (!peer.audioElement.muted && peer.audioElement.srcObject) {
            peer.audioElement.play().catch(showConnectionError);
        }
    }
    renderParticipants();
}

async function syncPeerMedia(peer) {
    await Promise.all(["audio", "video"].map(async kind => {
        const transceiver = peer.transceivers[kind];
        await transceiver.sender.replaceTrack(localTracks[kind]);
        transceiver.direction = desiredMediaDirection(kind);
    }));
}

async function replaceLocalTrack(kind, nextTrack, epoch = roomEpoch) {
    const currentTrack = localTracks[kind];
    const activePeers = [...peerConnections.values()].filter(peer => peer.transceivers);
    try {
        await Promise.all(activePeers.map(peer => peer.transceivers[kind].sender.replaceTrack(nextTrack)));
    } catch (error) {
        await Promise.all(activePeers.map(async peer => {
            try {
                await peer.transceivers[kind].sender.replaceTrack(currentTrack);
            } catch (rollbackError) {
                console.error("Could not restore a peer's previous media track.", rollbackError);
            }
        }));
        throw error;
    }
    if (epoch !== roomEpoch || !myConManClass.roomCode) {
        if (nextTrack) nextTrack.stop();
        return false;
    }

    if (currentTrack && localMediaStream) localMediaStream.removeTrack(currentTrack);
    localTracks[kind] = nextTrack;
    if (nextTrack) {
        if (!localMediaStream) localMediaStream = new MediaStream();
        localMediaStream.addTrack(nextTrack);
    }
    if (currentTrack) currentTrack.stop();
    const renegotiations = [];
    for (const [id, peer] of peerConnections) {
        const transceiver = peer.transceivers && peer.transceivers[kind];
        if (!transceiver) continue;
        const direction = desiredMediaDirection(kind);
        if (transceiver.direction === direction) continue;
        transceiver.direction = direction;
        if (peer.connection.localDescription || peer.connection.remoteDescription) {
            renegotiations.push(requestPeerNegotiation(id, peer));
        }
    }
    await Promise.all(renegotiations);
    renderMediaTiles();
    updateMediaControls();
    renderParticipants();
    return true;
}

async function toggleLocalMedia(kind) {
    if (localMediaPending.has(kind)) return;
    const epoch = roomEpoch;
    localMediaPending.add(kind);
    updateMediaControls();
    renderParticipants();
    try {
        if (localTracks[kind]) {
            await replaceLocalTrack(kind, null, epoch);
            return;
        }
        if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Camera and microphone access requires HTTPS. Open ConMan over HTTPS and grant browser permission.");
        }
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: kind === "audio",
            video: kind === "video"
        });
        if (epoch !== roomEpoch || !myConManClass.roomCode) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }
        const track = stream.getTracks().find(candidate => candidate.kind === kind);
        for (const unusedTrack of stream.getTracks()) {
            if (unusedTrack !== track) unusedTrack.stop();
        }
        if (!track) throw new Error(`The browser did not provide a ${kind} track.`);
        try {
            await replaceLocalTrack(kind, track, epoch);
        } catch (error) {
            track.stop();
            throw error;
        }
        track.addEventListener("ended", () => {
            if (localTracks[kind] === track) {
                replaceLocalTrack(kind, null, epoch).catch(showConnectionError);
            }
        }, { once: true });
    } catch (error) {
        showConnectionError(error);
    } finally {
        localMediaPending.delete(kind);
        updateMediaControls();
        renderParticipants();
    }
}

function stopLocalMedia() {
    for (const kind of ["audio", "video"]) {
        const track = localTracks[kind];
        localTracks[kind] = null;
        if (track) {
            if (localMediaStream) localMediaStream.removeTrack(track);
            track.stop();
        }
    }
    localMediaStream = null;
    updateMediaControls();
}

function updateConnectionStatus() {
    const otherMembers = [...myConManClass.members.keys()].filter(id => id !== myConManClass.memberId);
    const connected = otherMembers.filter(id => {
        const peer = peerConnections.get(id);
        return peer && peer.channel && peer.channel.readyState === "open";
    }).length;

    if (otherMembers.length === 0) {
        connectionStatus.textContent = "Share this code with up to 5 other devices.";
        connectionStatus.classList.remove("is-connected");
        document.querySelector("#room-title").textContent = "Waiting for devices";
    } else {
        connectionStatus.textContent = connected === otherMembers.length
            ? `Direct connections ready with ${connected} ${connected === 1 ? "device" : "devices"}.`
            : `Connected to ${connected} of ${otherMembers.length} devices. Establishing connections…`;
        connectionStatus.classList.toggle("is-connected", connected === otherMembers.length);
        document.querySelector("#room-title").textContent = connected === otherMembers.length ? "Connected" : "Connecting";
    }

    const anyOpenChannel = myConManClass.serverId && myConManClass.serverId !== myConManClass.memberId
        ? Boolean(peerConnections.get(myConManClass.serverId) && peerConnections.get(myConManClass.serverId).channel && peerConnections.get(myConManClass.serverId).channel.readyState === "open")
        : [...peerConnections.values()].some(peer => peer.channel && peer.channel.readyState === "open");
    messageInput.disabled = !anyOpenChannel;
    sendButton.disabled = !anyOpenChannel;
    renderParticipants();
}

function createPeer(member) {
    const connection = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });
    const peer = {
        connection,
        transceivers: null,
        channel: null,
        pendingCandidates: [],
        remoteStream: null,
        audioElement: null,
        offerPending: false,
        offerInProgress: false
    };
    if (myConManClass.memberOrder < member.order) {
        peer.transceivers = {
            audio: connection.addTransceiver("audio", { direction: desiredMediaDirection("audio") }),
            video: connection.addTransceiver("video", { direction: desiredMediaDirection("video") })
        };
    }
    peerConnections.set(member.id, peer);
    remoteMuted.add(member.id);
    peer.connection.ontrack = event => {
        if (event.streams.length > 0) {
            peer.remoteStream = event.streams[0];
        } else {
            if (!peer.remoteStream) peer.remoteStream = new MediaStream();
            if (!peer.remoteStream.getTracks().includes(event.track)) peer.remoteStream.addTrack(event.track);
        }
        event.track.addEventListener("mute", renderMediaTiles);
        event.track.addEventListener("unmute", renderMediaTiles);
        event.track.addEventListener("ended", renderMediaTiles);
        renderMediaTiles();
    };

    peer.connection.onicecandidate = event => {
        if (event.candidate) {
            sendSignal(member.id, "candidate", event.candidate.toJSON()).catch(showConnectionError);
        }
    };
    peer.connection.onconnectionstatechange = () => {
        if (peer.connection.connectionState === "failed") {
            showConnectionError(new Error(`Could not connect to ${myConManClass.getParticipantLabel(member.id)}. This network may require a TURN relay.`));
        }
        updateConnectionStatus();
    };
    peer.connection.ondatachannel = event => setupDataChannel(member.id, event.channel);
    return peer;
}

function ensurePeer(member) {
    let peer = peerConnections.get(member.id);
    if (!peer) {
        peer = createPeer(member);
        if (myConManClass.memberOrder < member.order) {
            const channel = peer.connection.createDataChannel("messages");
            setupDataChannel(member.id, channel);
            startOffer(member.id, peer).catch(showConnectionError);
        }
    }
    return peer;
}

function setupDataChannel(id, channel) {
    const peer = peerConnections.get(id);
    if (!peer || peer.channel === channel) return;
    peer.channel = channel;
    channel.onopen = () => {
        updateConnectionStatus();
        myConManClass.synchronizeRoomDataWithPeer(id);
        myConManClass.publishDeviceIdentity();
    };
    channel.onclose = updateConnectionStatus;
    channel.onmessage = event => {
        try {
            myConManClass.handleDataChannelMessage(id, event.data);
        } catch {
            showConnectionError(new Error("Received an invalid message from another device."));
        }
    };
    updateConnectionStatus();
    if (channel.readyState === "open") {
        myConManClass.synchronizeRoomDataWithPeer(id);
        myConManClass.publishDeviceIdentity();
    }
}

function adoptRemoteTransceivers(peer) {
    const transceivers = peer.connection.getTransceivers();
    const audio = transceivers.find(transceiver => transceiver.mid !== null && transceiver.receiver.track.kind === "audio");
    const video = transceivers.find(transceiver => transceiver.mid !== null && transceiver.receiver.track.kind === "video");
    if (!audio || !video) {
        throw new Error("The browser did not negotiate the room's audio and video channels.");
    }
    peer.transceivers = { audio, video };
}

async function startOffer(id, peer) {
    peer.offerPending = true;
    await createPendingOffer(id, peer);
}

async function requestPeerNegotiation(id, peer) {
    if (myConManClass.memberOrder < myConManClass.members.get(id).order) {
        peer.offerPending = true;
        await createPendingOffer(id, peer);
        return;
    }
    await sendSignal(id, "renegotiate", {});
}

async function createPendingOffer(id, peer) {
    if (!peer.offerPending || peer.offerInProgress || peer.connection.signalingState !== "stable") return;
    peer.offerPending = false;
    peer.offerInProgress = true;
    try {
        await syncPeerMedia(peer);
        const offer = await peer.connection.createOffer();
        await peer.connection.setLocalDescription(offer);
        await sendSignal(id, "offer", { sdp: offer.sdp });
    } finally {
        peer.offerInProgress = false;
    }
}

async function sendSignal(to, type, payload) {
    await myConManClass.api("signal", {
        method: "POST",
        query: `&room=${encodeURIComponent(myConManClass.roomCode)}`,
        body: { to, type, payload }
    });
}

async function handleSignal(signal) {
    const member = myConManClass.members.get(signal.from);
    if (!member) return;
    const peer = ensurePeer(member);

    if (signal.type === "offer" && member.order < myConManClass.memberOrder) {
        await peer.connection.setRemoteDescription({ type: "offer", sdp: signal.payload.sdp });
        adoptRemoteTransceivers(peer);
        await syncPeerMedia(peer);
        await flushCandidates(peer);
        const answer = await peer.connection.createAnswer();
        await peer.connection.setLocalDescription(answer);
        await sendSignal(member.id, "answer", { sdp: answer.sdp });
    } else if (signal.type === "answer" && member.order > myConManClass.memberOrder) {
        await peer.connection.setRemoteDescription({ type: "answer", sdp: signal.payload.sdp });
        await flushCandidates(peer);
        await createPendingOffer(member.id, peer);
    } else if (signal.type === "renegotiate" && member.order > myConManClass.memberOrder) {
        peer.offerPending = true;
        await createPendingOffer(member.id, peer);
    } else if (signal.type === "candidate") {
        if (peer.connection.remoteDescription) {
            await peer.connection.addIceCandidate(signal.payload);
        } else {
            peer.pendingCandidates.push(signal.payload);
        }
    }
}

async function flushCandidates(peer) {
    while (peer.pendingCandidates.length) {
        await peer.connection.addIceCandidate(peer.pendingCandidates.shift());
    }
}

function reconcileMembers(roster) {
    const nextMembers = new Map(roster.map(member => [member.id, member]));
    for (const [id, peer] of peerConnections) {
        if (!nextMembers.has(id)) {
            peer.connection.close();
            if (peer.audioElement) {
                peer.audioElement.pause();
                peer.audioElement.srcObject = null;
                peer.audioElement.remove();
            }
            const tile = mediaTiles.get(id);
            if (tile) tile.figure.remove();
            mediaTiles.delete(id);
            remoteMuted.delete(id);
            peerConnections.delete(id);
        }
    }
    myConManClass.members = nextMembers;
    if (myConManClass.serverId && !myConManClass.members.has(myConManClass.serverId)) {
        myConManClass.serverId = null;
    }
    for (const member of myConManClass.members.values()) {
        if (member.id !== myConManClass.memberId) ensurePeer(member);
    }
    renderMediaTiles();
    updateServerControls();
    updateConnectionStatus();
}

function updateDataCoordinator(coordinatorId) {
    const previousCoordinatorId = myConManClass.getDataCoordinatorId();
    myConManClass.setDataCoordinator(coordinatorId);
    coordinatorLastHeartbeatAt = myConManClass.coordinatorLastHeartbeatAt;
    if (previousCoordinatorId !== myConManClass.getDataCoordinatorId()) {
        coordinatorFailoverPending = false;
        nextCoordinatorFailoverAttemptAt = 0;
    }
}

function startCoordinatorMonitoring() {
    stopCoordinatorMonitoring();
    myConManClass.broadcastCoordinatorHeartbeat();
    coordinatorHeartbeatTimer = setInterval(() => myConManClass.broadcastCoordinatorHeartbeat(), DATA_COORDINATOR_HEARTBEAT_INTERVAL);
    coordinatorHealthTimer = setInterval(checkCoordinatorHealth, 1000);
}

function stopCoordinatorMonitoring() {
    if (coordinatorHeartbeatTimer !== null) {
        clearInterval(coordinatorHeartbeatTimer);
        coordinatorHeartbeatTimer = null;
    }
    if (coordinatorHealthTimer !== null) {
        clearInterval(coordinatorHealthTimer);
        coordinatorHealthTimer = null;
    }
}

function checkCoordinatorHealth() {
    const coordinatorId = myConManClass.getDataCoordinatorId();
    if (!coordinatorId || coordinatorId === myConManClass.memberId) return;
    if (!coordinatorLastHeartbeatAt) coordinatorLastHeartbeatAt = Date.now();
    if (Date.now() - coordinatorLastHeartbeatAt < DATA_COORDINATOR_TIMEOUT
        || coordinatorFailoverPending || Date.now() < nextCoordinatorFailoverAttemptAt) return;

    coordinatorFailoverPending = true;
    myConManClass.api("coordinator-failover", {
        method: "POST",
        query: `&room=${encodeURIComponent(myConManClass.roomCode)}`,
        body: { coordinatorId }
    }).then(result => {
        const previousCoordinatorId = myConManClass.getDataCoordinatorId();
        updateDataCoordinator(result.dataCoordinatorId || null);
        if (myConManClass.getDataCoordinatorId() === previousCoordinatorId) {
            coordinatorLastHeartbeatAt = Date.now();
            nextCoordinatorFailoverAttemptAt = Date.now() + 5000;
        }
        updateServerControls();
        if (myConManClass.getDataCoordinatorId() !== previousCoordinatorId) myConManClass.synchronizeRoomData();
    }).catch(error => {
        nextCoordinatorFailoverAttemptAt = Date.now() + 5000;
        showConnectionError(error);
    }).finally(() => {
        coordinatorFailoverPending = false;
    });
}

async function pollLoop() {
    const currentRoom = myConManClass.roomCode;
    while (polling && myConManClass.roomCode === currentRoom) {
        try {
            const result = await myConManClass.api("events", {
                query: `&room=${encodeURIComponent(currentRoom)}&after=${myConManClass.pollCursor}`
            });
            if (!polling || myConManClass.roomCode !== currentRoom) return;
            const previousCoordinatorId = myConManClass.getDataCoordinatorId();
            myConManClass.serverId = result.serverId || null;
            updateDataCoordinator(result.dataCoordinatorId || null);
            reconcileMembers(result.members);
            if (myConManClass.getDataCoordinatorId() !== previousCoordinatorId) myConManClass.synchronizeRoomData();
            for (const event of result.events) {
                try {
                    await handleSignal(event);
                } catch (error) {
                    showConnectionError(error);
                }
            }
            myConManClass.pollCursor = result.cursor;
            myConManClass.broadcastCoordinatorHeartbeat();
            checkCoordinatorHealth();
        } catch (error) {
            if (polling && myConManClass.roomCode === currentRoom) {
                setStatus(error.message);
                if (error.status === 403) {
                    polling = false;
                    myConManClass.stopRoomAutosave();
                    stopCoordinatorMonitoring();
                    roomEpoch++;
                    closePeerConnections();
                    stopLocalMedia();
                    myConManClass.leaveRoom();
                    roomEpoch = myConManClass.roomEpoch;
                    roomCodeInput.value = currentRoom;
                    myConManClass.memberId = "";
                    myConManClass.memberOrder = 0;
                    myConManClass.pollCursor = 0;
                    myConManClass.serverId = null;
                    myConManClass.dataCoordinatorId = null;
                    connection.hidden = true;
                    welcome.hidden = false;
                    document.querySelector(".shell").classList.remove("has-room");
                    renderParticipants();
                    clearError(connectionError);
                    showError(entryError, "This device was removed after 5 minutes of inactivity. Rejoin using the room code.");
                    return;
                }
                if (error.status === 404 || error.status === 410) {
                    polling = false;
                    myConManClass.stopRoomAutosave();
                    stopCoordinatorMonitoring();
                    roomEpoch++;
                    closePeerConnections();
                    myConManClass.members = new Map();
                    stopLocalMedia();
                    renderMediaTiles();
                    messageInput.disabled = true;
                    sendButton.disabled = true;
                    document.querySelector("#room-title").textContent = "Room closed";
                    renderParticipants();
                }
            }
        }
        await new Promise(resolve => setTimeout(resolve, 900));
    }
}

function setStatus(message) {
    connectionStatus.textContent = message;
    connectionStatus.classList.remove("is-connected");
}

function showConnectionError(error) {
    showError(connectionError, error instanceof Error ? error.message : "The connection could not be completed.");
}

myConManClass.onNewChatMessage = chatMessages => {
    /*
    * If a new chat message is received, clear the messages container and re-render all messages to ensure proper order and styling.
    * This approach avoids issues with message ordering and ensures that the latest messages are always displayed correctly.
    */
    messages.replaceChildren();
    for (const message of chatMessages) {
        const bubble = document.createElement("div");
        bubble.className = `message${message.own ? " is-own" : ""}`;
        const label = document.createElement("span");
        label.className = "message-label";
        label.textContent = message.sender;
        const content = document.createElement("span");
        content.textContent = message.text;
        bubble.append(label, content);
        messages.append(bubble);
    }
    messages.scrollTop = messages.scrollHeight;
}

function renderRoomData(data) {
    const formattedData = JSON.stringify(data, null, 2);
    if (formattedData !== jsonDataOutput.textContent) {
        jsonDataOutput.textContent = formattedData;
    }
}

function getMergedDataForExport() {
    return JSON.stringify(JSON.parse(jsonDataOutput.textContent), null, 2);
}

function renderSavedSnapshots(snapshots) {
    savedJsonList.replaceChildren();
    savedJsonHistory.hidden = false;
    if (snapshots.length === 0) {
        const emptyItem = document.createElement("li");
        emptyItem.textContent = "No saved data is available in this browser.";
        savedJsonList.append(emptyItem);
        return;
    }

    for (const snapshot of snapshots) {
        const item = document.createElement("li");
        const heading = document.createElement("div");
        heading.className = "saved-json-heading";
        const summary = document.createElement("span");
        const timestamp = snapshot.legacyKey ? myConManClass.latestRecordTimestamp(snapshot.data) : snapshot.savedAt;
        const date = timestamp === null ? null : new Date(timestamp);
        const dateText = !date || Number.isNaN(date.getTime()) ? "date unavailable" : date.toLocaleString();
        const dateLabel = snapshot.autoKey
            ? `Auto-saved ${dateText}`
            : snapshot.legacyKey ? `Latest update ${dateText}` : `Saved ${dateText}`;
        summary.textContent = `Room ${snapshot.room || "unknown"} · ${dateLabel} · ${snapshot.data.length} ${snapshot.data.length === 1 ? "record" : "records"}`;

        const importButton = document.createElement("button");
        importButton.className = "button button-secondary";
        importButton.type = "button";
        importButton.textContent = "Import to this room";
        importButton.addEventListener("click", () => importMergedDataText(JSON.stringify(snapshot.data)));
        heading.append(summary, importButton);

        const details = document.createElement("details");
        const detailsSummary = document.createElement("summary");
        detailsSummary.textContent = "View saved records";
        const preview = document.createElement("pre");
        preview.className = "saved-json-preview";
        preview.textContent = JSON.stringify(snapshot.data, null, 2);
        details.append(detailsSummary, preview);
        item.append(heading, details);
        savedJsonList.append(item);
    }
}

async function importMergedDataText(text) {
    clearError(jsonDataError);
    jsonDataStatus.textContent = "";
    try {
        jsonDataStatus.textContent = myConManClass.importRoomData(JSON.parse(text));
    } catch (error) {
        showError(jsonDataError, error.message);
    }
}

function saveMergedDataToLocalStorage() {
    clearError(jsonDataError);
    jsonDataStatus.textContent = "";
    try {
        const snapshots = myConManClass.readSavedSnapshots().filter(snapshot => !snapshot.autoKey);
        const legacyKeys = snapshots.map(snapshot => snapshot.legacyKey).filter(Boolean);
        snapshots.push({
            room: myConManClass.roomCode,
            savedAt: Date.now(),
            data: JSON.parse(getMergedDataForExport())
        });
        snapshots.sort((a, b) => b.savedAt - a.savedAt);
        localStorage.setItem(SAVED_DATA_KEY, JSON.stringify(snapshots));
        for (const key of legacyKeys) localStorage.removeItem(key);
        renderSavedSnapshots(myConManClass.readSavedSnapshots());
        jsonDataStatus.textContent = "Merged room data saved in this browser.";
    } catch (error) {
        showError(jsonDataError, `Could not save data in browser storage: ${error.message}`);
    }
}

async function loadMergedDataFromLocalStorage() {
    clearError(jsonDataError);
    jsonDataStatus.textContent = "";
    try {
        const snapshots = myConManClass.readSavedSnapshots();
        renderSavedSnapshots(snapshots);
        jsonDataStatus.textContent = `Showing ${snapshots.length} saved ${snapshots.length === 1 ? "snapshot" : "snapshots"}, newest first.`;
    } catch (error) {
        showError(jsonDataError, `Could not read browser storage: ${error.message}`);
    }
}

async function exportMergedDataToFile() {
    clearError(jsonDataError);
    jsonDataStatus.textContent = "";
    const content = getMergedDataForExport();
    const fileName = `conman-${myConManClass.roomCode}-merged-data.json`;
    try {
        if (typeof window.showSaveFilePicker === "function") {
            const fileHandle = await window.showSaveFilePicker({
                suggestedName: fileName,
                types: [{ description: "JSON file", accept: { "application/json": [".json"] } }]
            });
            const writable = await fileHandle.createWritable();
            await writable.write(content);
            await writable.close();
        } else {
            const fileUrl = URL.createObjectURL(new Blob([content], { type: "application/json" }));
            const link = document.createElement("a");
            link.href = fileUrl;
            link.download = fileName;
            link.click();
            setTimeout(() => URL.revokeObjectURL(fileUrl), 1000);
        }
        jsonDataStatus.textContent = "Merged room data exported to a JSON file.";
    } catch (error) {
        showError(jsonDataError, `Could not export the JSON file: ${error.message}`);
    }
}

async function handleMergedDataFileImport() {
    const file = importJsonFile.files[0];
    importJsonFile.value = "";
    if (!file) return;
    try {
        await importMergedDataText(await file.text());
    } catch (error) {
        showError(jsonDataError, `Could not read the selected file: ${error.message}`);
    }
}

async function sendJsonData(event) {
    event.preventDefault();
    clearError(jsonDataError);
    let updates;
    try {
        const parsed = JSON.parse(jsonDataInput.value);
        updates = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
        showError(jsonDataError, "Enter valid JSON.");
        return;
    }
    try {
        jsonDataStatus.textContent = myConManClass.importRoomData(updates);
        jsonDataInput.value = "";
    } catch (error) {
        showError(jsonDataError, error.message);
    }
}

function saveDeviceIdentity(event) {
    event.preventDefault();
    clearError(deviceIdentityError);
    deviceIdentityStatus.textContent = "";
    let name;
    try {
        name = myConManClass.saveDeviceName(deviceNameInput.value);
    } catch (error) {
        showError(deviceIdentityError, error.message);
        return;
    }
    deviceNameInput.value = name;
    const published = myConManClass.publishDeviceIdentity();
    deviceIdentityStatus.textContent = published
        ? "Device name saved and shared with the room."
        : "Device name saved on this browser. It will be shared when the coordinator is connected.";
}

function sendMessage(event) {
    event.preventDefault();
    let result;
    try {
        result = myConManClass.sendChatMessage(messageInput.value);
    } catch (error) {
        showConnectionError(error);
        return;
    }
    if (result.sent > 0) {
        messageInput.value = "";
        messageInput.focus();
    }
}

function closePeerConnections() {
    for (const peer of peerConnections.values()) {
        peer.connection.close();
        if (peer.audioElement) {
            peer.audioElement.pause();
            peer.audioElement.srcObject = null;
            peer.audioElement.remove();
        }
    }
    peerConnections.clear();
    mediaTiles.clear();
    remoteMuted.clear();
    mediaGrid.replaceChildren();
    audioPlayback.replaceChildren();
    mainTablePlaceholder.hidden = false;
}

async function leaveRoom() {
    polling = false;
    stopCoordinatorMonitoring();
    roomEpoch++;
    if (roomMenu.open) roomMenu.close();
    closePeerConnections();
    stopLocalMedia();
    let leaveError = "";
    try {
        await myConManClass.api("leave", { method: "POST", query: `&room=${encodeURIComponent(myConManClass.roomCode)}`, body: {} });
    } catch (error) {
        leaveError = error.message;
    }
    await myConManClass.leaveRoom();
    welcome.hidden = false;
    connection.hidden = true;
    document.querySelector(".shell").classList.remove("has-room");
    messageInput.disabled = true;
    sendButton.disabled = true;
    clearError(entryError);
    clearError(connectionError);
    if (leaveError) showError(entryError, `Left this device, but the server could not close the room: ${leaveError}`);
}

document.querySelector("#create-room").addEventListener("click", createRoom);
document.querySelector("#join-form").addEventListener("submit", joinRoom);
document.querySelector("#message-form").addEventListener("submit", sendMessage);
jsonDataForm.addEventListener("submit", sendJsonData);
document.querySelector("#open-room-menu").addEventListener("click", () => roomMenu.showModal());
document.querySelector("#close-room-menu").addEventListener("click", () => roomMenu.close());
document.querySelector("#leave-room").addEventListener("click", leaveRoom);
deviceIdentityForm.addEventListener("submit", saveDeviceIdentity);
document.querySelector("#save-json-local").addEventListener("click", saveMergedDataToLocalStorage);
document.querySelector("#load-json-local").addEventListener("click", loadMergedDataFromLocalStorage);
document.querySelector("#export-json-file").addEventListener("click", exportMergedDataToFile);
document.querySelector("#import-json-file-button").addEventListener("click", () => importJsonFile.click());
importJsonFile.addEventListener("change", handleMergedDataFileImport);
serverButton.addEventListener("click", setServerRole);
toggleAudioButton.addEventListener("click", () => toggleLocalMedia("audio"));
toggleVideoButton.addEventListener("click", () => toggleLocalMedia("video"));
document.querySelector("#copy-code").addEventListener("click", async event => {
    try {
        await navigator.clipboard.writeText(myConManClass.roomCode);
        event.currentTarget.textContent = "Copied";
        setTimeout(() => { event.currentTarget.textContent = "Copy code"; }, 1600);
    } catch {
        showConnectionError(new Error("Could not copy the code. Select and copy it manually."));
    }
});

document.querySelector("#copy-invite-link").addEventListener("click", async event => {
    try {
        await navigator.clipboard.writeText(inviteLink.href);
        event.currentTarget.textContent = "Link copied";
        setTimeout(() => { event.currentTarget.textContent = "Copy invite link"; }, 1600);
    } catch {
        showConnectionError(new Error("Could not copy the invite link. Open the link shown in the room panel manually."));
    }
});

document.querySelector("#room-code").addEventListener("input", event => {
    event.currentTarget.value = event.currentTarget.value.toUpperCase().replace(/[^A-Z2-9]/g, "");
});

const inviteCode = new URLSearchParams(window.location.search).get("room");
if (inviteCode && /^[A-HJ-NP-Z2-9]{8}$/i.test(inviteCode)) {
    roomCodeInput.value = inviteCode.toUpperCase();
    document.querySelector("#join-form").requestSubmit();
}
