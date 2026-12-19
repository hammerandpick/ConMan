(function () {
            const scene = document.querySelector("#vr-scene");
            const rig = document.querySelector("#rig");
            const camera = document.querySelector("#camera");
            const leftController = document.querySelector("#vr-left-controller");
            const enterVrButton = document.querySelector("#enter-vr");
            const vrTitle = document.querySelector("#vr-room-title");
            const vrStatus = document.querySelector("#vr-room-status");
            const vrCode = document.querySelector("#vr-room-code");
            const welcomeControls = document.querySelector("#vr-welcome-controls");
            const roomControls = document.querySelector("#vr-room-controls");
            const menuPanel = document.querySelector("#vr-menu-panel");
            const micControl = document.querySelector("#vr-toggle-mic");
            const cameraControl = document.querySelector("#vr-toggle-camera");
            const serverControl = document.querySelector("#vr-toggle-server");
            const mediaGrid = document.querySelector("#media-grid");
            const videoWall = document.querySelector("#vr-video-wall");
            const videoEmpty = document.querySelector("#vr-video-empty");
            const videoStatus = document.querySelector("#vr-video-status");
            const vrVideoPanels = new Map();
            const controllerMovement = {x: 0, y: 0};
            const keyboardMovement = {x: 0, y: 0};
            const movementInput = {x: 0, y: 0};
            const pressedKeys = new Set();
            const movementSpeed = 2;
            let nextVrVideoId = 0;

            AFRAME.registerComponent("vr-rig-movement", {
                tick: function (time, delta) {
                    if (!movementInput.x && !movementInput.y) return;

                    const forward = new THREE.Vector3();
                    camera.object3D.getWorldDirection(forward);
                    forward.y = 0;
                    forward.normalize();
                    const right = new THREE.Vector3(-forward.z, 0, forward.x);
                    const distance = movementSpeed * Math.min(delta, 50) / 1000;
                    rig.object3D.position.addScaledVector(forward, movementInput.y * distance);
                    rig.object3D.position.addScaledVector(right, -movementInput.x * distance);
                }
            });
            rig.setAttribute("vr-rig-movement", "");

            function setVrText(entity, text) {
                if (entity) entity.setAttribute("text", "value", text);
            }

            function syncVrVideoWall() {
                if (!mediaGrid || !videoWall) return;
                const videos = Array.from(mediaGrid.querySelectorAll(".video-tile video"));
                const activeVideos = new Set(videos);

                for (const [video, panel] of vrVideoPanels) {
                    if (!activeVideos.has(video)) {
                        panel.remove();
                        vrVideoPanels.delete(video);
                    }
                }

                videos.forEach((video, index) => {
                    if (!video.id) {
                        nextVrVideoId++;
                        video.id = `conman-vr-video-${nextVrVideoId}`;
                    }

                    let panel = vrVideoPanels.get(video);
                    if (!panel) {
                        panel = document.createElement("a-entity");
                        const screen = document.createElement("a-video");
                        const caption = document.createElement("a-text");
                        screen.setAttribute("width", "1.4");
                        screen.setAttribute("height", "0.84");
                        screen.setAttribute("material", "shader: flat; side: double");
                        caption.setAttribute("align", "center");
                        caption.setAttribute("width", "2");
                        caption.setAttribute("position", "0 -0.5 0.01");
                        caption.setAttribute("color", "#eef3fb");
                        panel.append(screen, caption);
                        videoWall.append(panel);
                        vrVideoPanels.set(video, panel);
                    }

                    const screen = panel.querySelector("a-video");
                    const caption = panel.querySelector("a-text");
                    screen.setAttribute("src", `#${video.id}`);
                    caption.setAttribute("value", video.closest(".video-tile").querySelector("figcaption").textContent);
                    panel.setAttribute("position", `${index % 2 === 0 ? -2.15 : 2.15} ${2.15 - Math.floor(index / 2) * 1.05} 0`);
                });

                videoEmpty.setAttribute("visible", videos.length ? "false" : "true");
            }

            function updateVrRoomInfo() {
                if (!vrTitle || !vrStatus || !vrCode) return;
                const title = document.querySelector("#room-title");
                const status = document.querySelector("#connection-status");
                const code = document.querySelector("#room-code-display");
                const welcome = document.querySelector("#welcome");
                const roomIsVisible = !welcome.hidden;
                vrTitle.setAttribute("value", title ? title.textContent : "ConMan");
                vrStatus.setAttribute(
                    "value",
                    status ? status.textContent : "Waiting for devices"
                );
                vrCode.setAttribute("value", code && code.textContent ? `Room ${code.textContent}` : "");
                welcomeControls.setAttribute("visible", roomIsVisible ? "true" : "false");
                roomControls.setAttribute("visible", roomIsVisible ? "false" : "true");
                document.querySelector("#vr-menu-create-room").setAttribute("visible", roomIsVisible ? "true" : "false");
                document.querySelector("#vr-menu-enter-code").setAttribute("visible", roomIsVisible ? "true" : "false");
                document.querySelector("#vr-menu-toggle-mic").setAttribute("visible", roomIsVisible ? "false" : "true");
                document.querySelector("#vr-menu-toggle-camera").setAttribute("visible", roomIsVisible ? "false" : "true");
                document.querySelector("#vr-menu-toggle-server").setAttribute("visible", roomIsVisible ? "false" : "true");
                document.querySelector("#vr-menu-leave-room").setAttribute("visible", roomIsVisible ? "false" : "true");

                const micButton = document.querySelector("#toggle-audio");
                const cameraButton = document.querySelector("#toggle-video");
                const serverButton = document.querySelector("#toggle-server");
                const micLabel = micButton ? micButton.textContent.replace("Enable ", "").replace("Disable ", "") : "Mic";
                const cameraLabel = cameraButton ? cameraButton.textContent.replace("Enable ", "").replace("Disable ", "") : "Camera";
                setVrText(micControl, micLabel);
                setVrText(cameraControl, cameraLabel);
                setVrText(document.querySelector("#vr-menu-toggle-mic"), micLabel);
                setVrText(document.querySelector("#vr-menu-toggle-camera"), cameraLabel);
                if (serverButton) {
                    const serverLabel = serverButton.textContent.trim().startsWith("Make") ? "Make Server" : "Remove Server";
                    setVrText(serverControl, serverLabel);
                    setVrText(document.querySelector("#vr-menu-toggle-server"), serverLabel);
                }
                syncVrVideoWall();
            }

            async function updateVrSupport() {
                let supported = false;
                if (navigator.xr && navigator.xr.isSessionSupported) {
                    try {
                        supported = await navigator.xr.isSessionSupported("immersive-vr");
                    } catch (error) {
                        supported = false;
                    }
                }
                enterVrButton.hidden = !supported;
            }

            enterVrButton.addEventListener("click", function () {
                if (!scene) return;
                if (scene.is && scene.is("vr-mode") && typeof scene.exitVR === "function") {
                    scene.exitVR();
                } else if (typeof scene.enterVR === "function") {
                    scene.enterVR();
                }
            });

            function vrActivate(selector) {
                const element = document.querySelector(selector);
                if (element) element.click();
            }

            function setVrMenuOpen(isOpen) {
                menuPanel.setAttribute("visible", isOpen ? "true" : "false");
            }

            const minimizedEntryChildren = new WeakMap();

            function hideEntryContent(entry, toggle, savedVisibility) {
                Array.from(entry.children).forEach(function (child) {
                    if (child === toggle) return;
                    if (child.contains(toggle)) {
                        hideEntryContent(child, toggle, savedVisibility);
                        return;
                    }

                    savedVisibility.push({
                        element: child,
                        visible: child.getAttribute("visible")
                    });
                    child.setAttribute("visible", "false");
                });
            }

            function getEntryHeight(entry) {
                entry.object3D.updateMatrixWorld(true);
                const inverseMatrixWorld = entry.object3D.matrixWorld.clone().invert();
                const bounds = new THREE.Box3();
                let hasGeometry = false;

                entry.object3D.traverse(function (object) {
                    if (!object.geometry) return;
                    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
                    if (!object.geometry.boundingBox) return;

                    const relativeTransform = inverseMatrixWorld.clone().multiply(object.matrixWorld);
                    bounds.union(object.geometry.boundingBox.clone().applyMatrix4(relativeTransform));
                    hasGeometry = true;
                });

                return hasGeometry ? bounds.getSize(new THREE.Vector3()).y : 0;
            }

            function minimizeEntry(entry, button) {
                if (minimizedEntryChildren.has(entry)) return;

                const savedVisibility = [];
                const originalPosition = button.object3D.position.clone();
                const height = getEntryHeight(entry);
                const buttonParent = button.object3D.parent;
                const entryOrigin = entry.object3D.localToWorld(new THREE.Vector3());
                const entryLowerPoint = entry.object3D.localToWorld(new THREE.Vector3(0, -height, 0));
                const parentOffset = buttonParent.worldToLocal(entryLowerPoint.clone())
                    .sub(buttonParent.worldToLocal(entryOrigin.clone()));
                hideEntryContent(entry, button, savedVisibility);
                minimizedEntryChildren.set(entry, {
                    children: savedVisibility,
                    buttonPosition: originalPosition.clone()
                });
                const minimizedPosition = originalPosition.clone().add(parentOffset);
                button.setAttribute("position", {
                    x: minimizedPosition.x,
                    y: minimizedPosition.y,
                    z: minimizedPosition.z
                });
                button.classList.remove("vr-close-button");
                button.classList.add("vr-open-button");
            }

            function openEntry(entry, button) {
                const state = minimizedEntryChildren.get(entry);
                if (!state) return;

                button.setAttribute("position", {
                    x: state.buttonPosition.x,
                    y: state.buttonPosition.y,
                    z: state.buttonPosition.z
                });
                state.children.forEach(function (childState) {
                    if (childState.visible === null) childState.element.removeAttribute("visible");
                    else childState.element.setAttribute("visible", childState.visible);
                });
                minimizedEntryChildren.delete(entry);
                button.classList.remove("vr-open-button");
                button.classList.add("vr-close-button");
            }

            scene.addEventListener("click", function (event) {
                if (!(event.target instanceof Element)) return;

                const button = event.target.closest("a-box.vr-close-button, a-box.vr-open-button");
                if (!button || !scene.contains(button)) return;

                const entry = button.closest("a-entity");
                if (!entry) return;

                if (button.classList.contains("vr-close-button")) minimizeEntry(entry, button);
                else openEntry(entry, button);
            });

            function syncMovementInput() {
                const x = controllerMovement.x + keyboardMovement.x;
                const y = controllerMovement.y + keyboardMovement.y;
                const magnitude = Math.hypot(x, y);
                const scale = magnitude > 1 ? 1 / magnitude : 1;
                movementInput.x = x * scale;
                movementInput.y = y * scale;
            }

            function updateControllerMovement(event) {
                const controller = Object.values(leftController.components).find(function (component) {
                    return component.controllerPresent && component.mapping;
                });
                const mapping = controller && controller.mapping[controller.data.hand]
                    ? controller.mapping[controller.data.hand]
                    : controller && controller.mapping;
                const axes = mapping && mapping.axes;
                const stickAxes = axes && (axes.thumbstick || axes.touchpad);
                const axis = event.detail && event.detail.axis;
                if (!axis) return;
                const axisIndices = stickAxes || (axis.length >= 4 ? [2, 3] : [0, 1]);
                const x = axis[axisIndices[0]] || 0;
                const y = axis[axisIndices[1]] || 0;
                const magnitude = Math.hypot(x, y);
                const deadzone = 0.15;
                const scale = magnitude > deadzone
                    ? (Math.min(magnitude, 1) - deadzone) / ((1 - deadzone) * magnitude)
                    : 0;

                controllerMovement.x = x * scale;
                controllerMovement.y = y * scale;
                syncMovementInput();
            }

            function updateKeyboardMovement() {
                const forward = pressedKeys.has("w") || pressedKeys.has("arrowup");
                const backward = pressedKeys.has("s") || pressedKeys.has("arrowdown");
                const left = pressedKeys.has("a") || pressedKeys.has("arrowleft");
                const right = pressedKeys.has("d") || pressedKeys.has("arrowright");
                keyboardMovement.x = Number(right) - Number(left);
                keyboardMovement.y = Number(backward) - Number(forward);
                syncMovementInput();
            }

            function handleMovementKey(event, isDown) {
                const key = event.key.toLowerCase();
                if (!["w", "a", "s", "d", "arrowup", "arrowleft", "arrowdown", "arrowright"].includes(key)) return;

                const activeElement = document.activeElement;
                const isTextEntry = activeElement && (
                    activeElement.matches("input, textarea, select") || activeElement.isContentEditable
                );
                if (isDown && isTextEntry) return;

                event.preventDefault();
                if (isDown) pressedKeys.add(key);
                else pressedKeys.delete(key);
                updateKeyboardMovement();
            }

            document.querySelector("#vr-create-room").addEventListener("click", function () {
                vrActivate("#create-room");
            });
            document.querySelector("#vr-open-room-code").addEventListener("click", function () {
                const roomCodeInput = document.querySelector("#room-code");
                if (roomCodeInput) {
                    roomCodeInput.focus();
                    roomCodeInput.select();
                }
            });
            document.querySelector("#vr-toggle-mic").addEventListener("click", function () {
                vrActivate("#toggle-audio");
            });
            document.querySelector("#vr-toggle-camera").addEventListener("click", function () {
                vrActivate("#toggle-video");
            });
            document.querySelector("#vr-open-menu").addEventListener("click", function () {
                setVrMenuOpen(true);
            });
            document.querySelector("#vr-open-menu-welcome").addEventListener("click", function () {
                setVrMenuOpen(true);
            });
            document.querySelector("#vr-menu-close").addEventListener("click", function () {
                setVrMenuOpen(false);
            });
            document.querySelector("#vr-menu-create-room").addEventListener("click", function () {
                setVrMenuOpen(false);
                vrActivate("#create-room");
            });
            document.querySelector("#vr-menu-enter-code").addEventListener("click", function () {
                setVrMenuOpen(false);
                vrActivate("#vr-open-room-code");
            });
            document.querySelector("#vr-menu-toggle-mic").addEventListener("click", function () {
                vrActivate("#toggle-audio");
            });
            document.querySelector("#vr-menu-toggle-camera").addEventListener("click", function () {
                vrActivate("#toggle-video");
            });
            document.querySelector("#vr-menu-toggle-server").addEventListener("click", function () {
                vrActivate("#toggle-server");
            });
            document.querySelector("#vr-menu-leave-room").addEventListener("click", function () {
                setVrMenuOpen(false);
                vrActivate("#leave-room");
            });
            document.querySelector("#vr-toggle-server").addEventListener("click", function () {
                vrActivate("#toggle-server");
            });
            document.querySelector("#vr-leave-room").addEventListener("click", function () {
                vrActivate("#leave-room");
            });

            leftController.addEventListener("axismove", updateControllerMovement);
            leftController.addEventListener("controllerdisconnected", function () {
                controllerMovement.x = 0;
                controllerMovement.y = 0;
                syncMovementInput();
            });
            window.addEventListener("keydown", function (event) {
                handleMovementKey(event, true);
            });
            window.addEventListener("keyup", function (event) {
                handleMovementKey(event, false);
            });
            window.addEventListener("blur", function () {
                pressedKeys.clear();
                keyboardMovement.x = 0;
                keyboardMovement.y = 0;
                syncMovementInput();
            });
            scene.addEventListener("enter-vr", function () {
                enterVrButton.textContent = "Exit VR";
                videoStatus.setAttribute("value", "");
                syncVrVideoWall();
                for (const video of mediaGrid.querySelectorAll(".video-tile video")) {
                    video.play().catch(function (error) {
                        console.error("Could not resume a room video in VR.", error);
                        videoStatus.setAttribute("value", "A video could not start. Check camera permissions and try again.");
                    });
                }
            });
            scene.addEventListener("exit-vr", function () {
                enterVrButton.textContent = "Enter VR";
                pressedKeys.clear();
                controllerMovement.x = 0;
                controllerMovement.y = 0;
                keyboardMovement.x = 0;
                keyboardMovement.y = 0;
                movementInput.x = 0;
                movementInput.y = 0;
            });

            updateVrRoomInfo();
            updateVrSupport();
            new MutationObserver(syncVrVideoWall).observe(mediaGrid, {
                childList: true,
                subtree: true,
                characterData: true
            });
            new MutationObserver(updateVrRoomInfo).observe(document.body, {
                childList: true,
                subtree: true,
                characterData: true
            });
        }());