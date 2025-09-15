
import React, { useState, useCallback, useEffect, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import { GoogleGenAI, Modality } from "@google/genai";

// ==================================================================================
// --- START OF utils/blob.ts ---
// ==================================================================================
const dataUrlToBlob = (dataUrl) => {
    const parts = dataUrl.split(',');
    const mimeTypePart = parts[0].match(/:(.*?);/);
    if (!mimeTypePart || !parts[1]) {
        throw new Error('Invalid data URL format.');
    }
    const mimeType = mimeTypePart[1];
    const byteCharacters = atob(parts[1]);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    return new Blob([byteArray], { type: mimeType });
};
// ==================================================================================
// --- START OF utils/db.ts ---
// ==================================================================================
const DB_NAME = 'GeminiGenDB';
const DB_VERSION = 1;
const STORE_NAME = 'gallery';
let db = null;
const initDB = () => {
    return new Promise((resolve, reject) => {
        if (db) {
            return resolve(db);
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
            const dbInstance = event.target.result;
            if (!dbInstance.objectStoreNames.contains(STORE_NAME)) {
                dbInstance.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
            }
        };
        request.onsuccess = (event) => {
            db = event.target.result;
            resolve(db);
        };
        request.onerror = (event) => {
            console.error('IndexedDB error:', event.target.error);
            reject('Error opening IndexedDB.');
        };
    });
};
const addGalleryItem = async (item) => {
    const db = await initDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.add(item);
        request.onsuccess = () => {
            resolve(request.result);
        };
        request.onerror = () => {
            reject('Could not add item to gallery.');
        };
    });
};
const getAllGalleryItems = async () => {
    const db = await initDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.getAll();
        request.onsuccess = () => {
            const sortedItems = request.result.sort((a, b) => b.timestamp - a.timestamp);
            resolve(sortedItems);
        };
        request.onerror = () => {
            reject('Could not retrieve gallery items.');
        };
    });
};
const deleteGalleryItem = async (id) => {
    const db = await initDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.delete(id);
        request.onsuccess = () => {
            resolve();
        };
        request.onerror = () => {
            reject('Could not delete item from gallery.');
        };
    });
};
// ==================================================================================
// --- START OF utils/download.ts ---
// ==================================================================================
const triggerStandardDownload = (url, filename) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
};
const downloadFile = async (url, filename, directoryHandle) => {
    if (!url) {
        console.error("Download failed: URL is null.");
        return;
    }
    let blob;
    let fileExtension;
    try {
        const response = await fetch(url);
        blob = await response.blob();
        const mimeType = blob.type;
        if (mimeType.startsWith('video/')) {
            fileExtension = mimeType.split('/')[1] || 'mp4';
        }
        else if (mimeType.startsWith('image/')) {
            fileExtension = mimeType.split('/')[1] || 'png';
        }
        else {
            fileExtension = 'bin';
        }
    }
    catch (error) {
        console.error("Failed to fetch download content:", error);
        alert("Could not download the file. The source may be invalid.");
        return;
    }
    const sanitizedBase = filename
        .trim()
        .replace(/\.(mp4|png|jpg|jpeg|gif|webp)$/i, '')
        .replace(/[\\/:"*?<>|\x00-\x1f\x7f]/g, '_')
        .replace(/[\s.]+$/, '');
    const baseFilename = sanitizedBase || 'gemini-generated';
    const fullFilename = `${baseFilename}.${fileExtension}`;
    if (directoryHandle && 'getFileHandle' in directoryHandle) {
        try {
            const fileHandle = await directoryHandle.getFileHandle(fullFilename, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            alert(`File saved as ${fullFilename} in '${directoryHandle.name}'!`);
            return;
        }
        catch (err) {
            console.error('Error saving with File System Access API:', err);
            if (err.name !== 'AbortError') {
                alert(`Could not save automatically. Error: ${err.message}. Falling back to standard download.`);
            }
        }
    }
    triggerStandardDownload(URL.createObjectURL(blob), fullFilename);
};
// ==================================================================================
// --- START OF utils/thumbnail.ts ---
// ==================================================================================
const generateThumbnailFromVideo = (videoUrl, seekTime = 1) => {
    return new Promise((resolve, reject) => {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) {
            return reject(new Error('Failed to get 2D context from canvas.'));
        }
        video.addEventListener('loadedmetadata', () => {
            video.currentTime = Math.min(seekTime, video.duration);
        });
        video.addEventListener('seeked', () => {
            requestAnimationFrame(() => {
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                context.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
                const thumbnailUrl = canvas.toDataURL('image/jpeg', 0.9);
                video.remove();
                canvas.remove();
                resolve(thumbnailUrl);
            });
        });
        video.addEventListener('error', (e) => {
            console.error("Video error:", e);
            video.remove();
            canvas.remove();
            reject(new Error('Failed to load video for thumbnail generation.'));
        });
        video.src = videoUrl;
        video.load();
    });
};
// ==================================================================================
// --- START OF services/authService.ts ---
// ==================================================================================
const USERS_STORAGE_KEY = 'gemini-gen-users';
const SESSION_STORAGE_KEY = 'gemini-gen-session';
const getUsers = () => {
    try {
        const users = localStorage.getItem(USERS_STORAGE_KEY);
        return users ? JSON.parse(users) : {};
    }
    catch {
        return {};
    }
};
const saveUsers = (users) => {
    localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
};
const hashPassword = async (password) => {
    const enc = new TextEncoder();
    const hash = await window.crypto.subtle.digest('SHA-256', enc.encode(password));
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
};
const signUp = async (username, password) => {
    const users = getUsers();
    if (users[username]) {
        return null; // User already exists
    }
    const hashedPassword = await hashPassword(password);
    users[username] = { hashedPassword };
    saveUsers(users);
    const user = { username };
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
    return user;
};
const login = async (username, password) => {
    const users = getUsers();
    const userData = users[username];
    if (!userData) {
        return null; // User not found
    }
    const hashedPassword = await hashPassword(password);
    if (hashedPassword !== userData.hashedPassword) {
        return null; // Invalid password
    }
    const user = { username };
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
    return user;
};
const logout = () => {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
};
const getCurrentUser = () => {
    try {
        const session = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (session) {
            const user = JSON.parse(session);
            return user;
        }
        return null;
    }
    catch {
        return null;
    }
};
// ==================================================================================
// --- START OF services/geminiService.ts ---
// ==================================================================================
const videoGenerationSteps = [
    { percent: 0, message: "Initiating generation..." },
    { percent: 10, message: "Analyzing prompt and preparing assets..." },
    { percent: 25, message: "Generating keyframes and structure..." },
    { percent: 50, message: "Rendering the main video sequence..." },
    { percent: 75, message: "Applying effects and encoding..." },
    { percent: 95, message: "Finalizing and preparing for download..." },
];
const generateVideo = async (prompt, options, image, onProgress) => {
    var _a, _b, _c, _d;
    if (!prompt.trim()) {
        throw new Error("A prompt is required for video generation.");
    }
    if (!process.env.API_KEY) {
        throw new Error("API Key is not configured in environment variables.");
    }
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    const model = options.videoModel;
    let finalPrompt = prompt;
    if (options.cameraMovement && options.cameraMovement !== 'Static') {
        finalPrompt = `Camera Movement: ${options.cameraMovement}. ${prompt}`;
    }
    const requestPayload = {
        model,
        prompt: finalPrompt,
        config: {
            numberOfVideos: 1,
            durationSecs: options.duration,
            aspectRatio: options.aspectRatio,
        }
    };
    if (image) {
        requestPayload.image = {
            imageBytes: image.base64,
            mimeType: image.mimeType,
        };
    }
    let operation;
    try {
        operation = await ai.models.generateVideos(requestPayload);
    }
    catch (error) {
        console.error("Error starting video generation:", error);
        throw new Error(error instanceof Error ? `Failed to start video generation: ${error.message}` : "An unknown error occurred during video generation initiation.");
    }
    onProgress(videoGenerationSteps[0].message, 0);
    let pollingCount = 0;
    let simulatedStepIndex = 0;
    while (operation && !operation.done) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        pollingCount++;
        try {
            operation = await ai.operations.getVideosOperation({ operation });
        }
        catch (error) {
            console.error("Error polling for video status:", error);
            throw new Error(error instanceof Error ? `Failed to get video status: ${error.message}` : "An unknown error occurred while checking video status.");
        }
        const metadata = operation.metadata;
        const progressPercentValue = (_b = (_a = metadata) === null || _a === void 0 ? void 0 : _a.progressPercent) !== null && _b !== void 0 ? _b : (_c = metadata) === null || _c === void 0 ? void 0 : _c.progress;
        if (progressPercentValue !== null) {
            let progress = progressPercentValue;
            if (progress > 0 && progress <= 1) {
                progress *= 100;
            }
            const finalProgress = Math.round(progress);
            let currentStepMessage = videoGenerationSteps[0].message;
            for (const step of videoGenerationSteps) {
                if (finalProgress >= step.percent) {
                    currentStepMessage = step.message;
                }
                else {
                    break;
                }
            }
            onProgress(currentStepMessage, finalProgress);
        }
        else {
            if (pollingCount > 1 && pollingCount % 2 === 0 && simulatedStepIndex < videoGenerationSteps.length - 1) {
                simulatedStepIndex++;
            }
            const simulatedStep = videoGenerationSteps[simulatedStepIndex];
            onProgress(simulatedStep.message, simulatedStep.percent);
        }
    }
    if (!((_a = (_b = operation === null || operation === void 0 ? void 0 : operation.response) === null || _b === void 0 ? void 0 : _b.generatedVideos[0]) === null || _a === void 0 ? void 0 : _a.video) || !((_c = (_d = operation === null || operation === void 0 ? void 0 : operation.response) === null || _d === void 0 ? void 0 : _d.generatedVideos[0]) === null || _c === void 0 ? void 0 : _c.video.uri)) {
        throw new Error("Video generation completed, but no video URI was found.");
    }
    onProgress("Generation complete! Fetching video...", 100);
    const downloadLink = operation.response.generatedVideos[0].video.uri;
    const response = await fetch(`${downloadLink}&key=${process.env.API_KEY}`);
    if (!response.ok) {
        throw new Error(`Failed to download video. Status: ${response.status}`);
    }
    const videoBlob = await response.blob();
    return URL.createObjectURL(videoBlob);
};
const generateImage = async (prompt, options, images, onProgress) => {
    var _a, _b, _c, _d;
    if (!prompt.trim()) {
        throw new Error("A prompt is required for image generation.");
    }
    if (!process.env.API_KEY) {
        throw new Error("API Key is not configured in environment variables.");
    }
    onProgress("Initializing image generation...", 0);
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    if (images && images.length > 0) {
        onProgress("Sending request for image editing...", 30);
        const imageParts = images.map(image => ({
            inlineData: {
                mimeType: image.mimeType,
                data: image.base64,
            },
        }));
        const textPart = { text: prompt };
        const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash-image-preview',
            contents: { parts: [...imageParts, textPart] },
            config: {
                responseModalities: [Modality.IMAGE, Modality.TEXT],
            },
        });
        onProgress("Processing edited image response...", 70);
        let imageUrl = null;
        let text = null;
        if ((_b = (_a = response.candidates) === null || _a === void 0 ? void 0 : _a[0].content) === null || _b === void 0 ? void 0 : _b.parts) {
            for (const part of response.candidates[0].content.parts) {
                if (part.inlineData) {
                    imageUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
                }
                if (part.text) {
                    text = part.text;
                }
            }
        }
        if (!imageUrl) {
            throw new Error("Image editing finished, but no image data was returned.");
        }
        onProgress("Image edited successfully!", 100);
        return { imageUrl, text };
    }
    else {
        onProgress("Sending request to Imagen model...", 30);
        const response = await ai.models.generateImages({
            model: options.imageModel,
            prompt: prompt,
            config: {
                numberOfImages: 1,
                aspectRatio: options.aspectRatio,
            },
        });
        onProgress("Processing response...", 70);
        if (!((_c = (_d = response.generatedImages) === null || _d === void 0 ? void 0 : _d[0]) === null || _c === void 0 ? void 0 : _c.image.imageBytes)) {
            throw new Error("No image data returned from the Imagen model.");
        }
        const base64ImageBytes = response.generatedImages[0].image.imageBytes;
        const imageUrl = `data:image/png;base64,${base64ImageBytes}`;
        onProgress("Image generated successfully!", 100);
        return { imageUrl, text: null };
    }
};
// ==================================================================================
// --- START OF hooks/useGallery.ts ---
// ==================================================================================
const useGallery = () => {
    const [galleryItems, setGalleryItems] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState(null);
    const loadItems = useCallback(async () => {
        try {
            setIsLoading(true);
            setError(null);
            const items = await getAllGalleryItems();
            setGalleryItems(items);
        }
        catch (err) {
            console.error("Failed to load gallery items:", err);
            setError(err instanceof Error ? err.message : 'An unknown error occurred.');
        }
        finally {
            setIsLoading(false);
        }
    }, []);
    useEffect(() => {
        loadItems();
    }, [loadItems]);
    const addItem = async (itemData) => {
        try {
            const newId = await addGalleryItem(itemData);
            const newItem = { ...itemData, id: newId };
            // Sort by timestamp desc after adding
            setGalleryItems(prevItems => [newItem, ...prevItems].sort((a, b) => b.timestamp - a.timestamp));
        }
        catch (err) {
            console.error("Failed to add gallery item:", err);
        }
    };
    const deleteItem = async (id) => {
        try {
            await deleteGalleryItem(id);
            setGalleryItems(prevItems => prevItems.filter(item => item.id !== id));
        }
        catch (err) {
            console.error("Failed to delete gallery item:", err);
        }
    };
    return { galleryItems, isLoading, error, addItem, deleteItem, reload: loadItems };
};
// ==================================================================================
// --- START OF components/icons.tsx ---
// ==================================================================================
const VideoIcon = () => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: "h-16 w-16 text-neutral-600", fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" }));
const ImageIcon = () => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: "h-16 w-16 text-neutral-600", fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" }));
const UploadIcon = () => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: "mx-auto h-12 w-12 text-neutral-600", fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M12 15v-6m0 0l-3 3m3-3l3 3" }));
const CameraIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1.5 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.776 48.776 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" }),
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0zM18.75 10.5h.008v.008h-.008V10.5z" }));
const SettingsIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066 2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" }),
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M15 12a3 3 0 11-6 0 3 3 0 016 0z" }));
const CloseIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M6 18L18 6M6 6l12 12" }));
const CopyIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" }));
const SaveIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M5 13l4 4L19 7" }));
const DeleteIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" }));
const ChevronDownIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M19 9l-7 7-7-7" }));
const EyeIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M15 12a3 3 0 11-6 0 3 3 0 016 0z" }),
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" }));
const EyeOffIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" }));
const KeyIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H5v-2H3v-2H1.258a1 1 0 01-.97-1.243l1.258-7.547a1 1 0 01.97-1.243H4v-2.251c0-1.036.84-1.875 1.875-1.875H13.5A2.25 2.25 0 0115.75 6v1.5" }));
const GalleryIcon = () => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: "h-16 w-16 text-neutral-600", fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" }));
const DownloadIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" }));
const LogoutIcon = ({ className }) => React.createElement("svg", { xmlns: "http://www.w3.org/2000/svg", className: className, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 2 },
    React.createElement("path", { strokeLinecap: "round", strokeLinejoin: "round", d: "M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" }));
// ==================================================================================
// --- START OF components/LoadingAnimation.tsx ---
// ==================================================================================
const LoadingAnimation = ({ progress }) => {
    const size = 100;
    const strokeWidth = 8;
    const radius = (size - strokeWidth) / 2;
    const circumference = radius * 2 * Math.PI;
    const offset = circumference - (progress / 100) * circumference;
    return (React.createElement("div", { className: "relative flex justify-center items-center w-28 h-28", "aria-label": `Loading progress: ${progress}%`, role: "progressbar", "aria-valuenow": progress },
        React.createElement("svg", { className: "transform -rotate-90", width: size, height: size, viewBox: `0 0 ${size} ${size}` },
            React.createElement("circle", { className: "text-neutral-700", stroke: "currentColor", strokeWidth: strokeWidth, fill: "transparent", r: radius, cx: size / 2, cy: size / 2 }),
            React.createElement("circle", { className: "text-purple-500 animate-pulse", stroke: "currentColor", strokeWidth: strokeWidth, strokeDasharray: circumference, strokeLinecap: "round", fill: "transparent", r: radius, cx: size / 2, cy: size / 2, style: { strokeDashoffset: offset, transition: 'stroke-dashoffset 0.35s linear', filter: `drop-shadow(0 0 3px currentColor)` } })),
        React.createElement("div", { className: "absolute inset-0 flex items-center justify-center" },
            React.createElement("span", { className: "text-xl font-bold text-neutral-300 tabular-nums" }, `${Math.round(progress)}%`))));
};
// ==================================================================================
// --- START OF components/Modal.tsx ---
// ==================================================================================
const Modal = ({ isOpen, onClose, title, children, size = 'md' }) => {
    if (!isOpen) {
        return null;
    }
    const sizeClasses = {
        md: 'max-w-md',
        lg: 'max-w-2xl',
        xl: 'max-w-5xl',
    };
    return (React.createElement("div", { className: "fixed inset-0 bg-black bg-opacity-70 z-50 flex justify-center items-start pt-16 sm:items-center sm:pt-0", "aria-modal": "true", role: "dialog", onClick: onClose },
        React.createElement("div", { className: `bg-neutral-800 rounded-lg shadow-xl w-full m-4 border border-neutral-700 animate-in fade-in-0 zoom-in-95 ${sizeClasses[size]}`, onClick: (e) => e.stopPropagation() },
            React.createElement("div", { className: "flex justify-between items-center p-4 border-b border-neutral-700" },
                React.createElement("h2", { className: "text-lg font-semibold text-neutral-100" }, title),
                React.createElement("button", { onClick: onClose, className: "p-1 rounded-full text-neutral-400 hover:bg-neutral-700 hover:text-neutral-100 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500", "aria-label": "Close modal" },
                    React.createElement(CloseIcon, { className: "h-6 w-6" }))),
            React.createElement("div", { className: "p-6" }, children))));
};
// ==================================================================================
// --- START OF components/AuthPage.tsx ---
// ==================================================================================
const AuthPage = ({ onLoginSuccess }) => {
    const [isLoginView, setIsLoginView] = useState(true);
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState(null);
    const [isKeyVisible, setIsKeyVisible] = useState(false);
    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!username.trim() || !password.trim()) {
            setError('Username and password cannot be empty.');
            return;
        }
        setError(null);
        setIsLoading(true);
        try {
            let user;
            if (isLoginView) {
                user = await login(username, password);
                if (!user) {
                    throw new Error('Invalid username or password.');
                }
            }
            else {
                user = await signUp(username, password);
                if (!user) {
                    throw new Error('Username already exists or could not be created.');
                }
            }
            onLoginSuccess(user);
        }
        catch (err) {
            setError(err instanceof Error ? err.message : 'An unknown error occurred.');
        }
        finally {
            setIsLoading(false);
        }
    };
    const toggleView = () => {
        setIsLoginView(!isLoginView);
        setError(null);
        setUsername('');
        setPassword('');
    };
    return (React.createElement("div", { className: "min-h-screen flex items-center justify-center bg-neutral-900 font-sans p-4" },
        React.createElement("div", { className: "w-full max-w-md space-y-8 animate-in fade-in-0" },
            React.createElement("div", { className: "text-center" },
                React.createElement("h1", { className: "text-4xl sm:text-5xl font-black text-transparent bg-clip-text bg-gradient-to-r from-purple-600 to-pink-500 tracking-wide", style: { textShadow: '2px 2px 4px rgba(0,0,0,0.4)' } }, "VIDEO & IMAGE GENERATOR")),
            React.createElement("div", { className: "bg-neutral-800/50 p-8 rounded-xl border border-neutral-700 shadow-xl" },
                React.createElement("h2", { className: "text-2xl font-bold text-center text-neutral-100 mb-6" }, isLoginView ? 'Log In' : 'Sign Up'),
                React.createElement("form", { onSubmit: handleSubmit, className: "space-y-6" },
                    React.createElement("div", null,
                        React.createElement("label", { htmlFor: "username", className: "block text-sm font-semibold text-neutral-300 mb-2" }, "Username"),
                        React.createElement("input", { id: "username", type: "text", value: username, onChange: (e) => setUsername(e.target.value), disabled: isLoading, className: "block w-full bg-neutral-800 border border-neutral-600 rounded-md shadow-sm py-2 px-3 text-neutral-100 placeholder-neutral-500 focus:outline-none focus:ring-2 focus:ring-purple-500 sm:text-sm disabled:opacity-50", placeholder: "Enter your username", autoComplete: "username" })),
                    React.createElement("div", null,
                        React.createElement("label", { htmlFor: "password", className: "block text-sm font-semibold text-neutral-300 mb-2" }, "Password"),
                        React.createElement("div", { className: "relative" },
                            React.createElement("span", { className: "pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3" },
                                React.createElement(KeyIcon, { className: "h-5 w-5 text-neutral-500" })),
                            React.createElement("input", { id: "password", type: isKeyVisible ? 'text' : 'password', value: password, onChange: (e) => setPassword(e.target.value), disabled: isLoading, className: "block w-full bg-neutral-800 border border-neutral-600 rounded-md shadow-sm py-2 pl-10 pr-10 text-neutral-100 placeholder-neutral-500 focus:outline-none focus:ring-2 focus:ring-purple-500 sm:text-sm disabled:opacity-50", placeholder: "Enter your password", autoComplete: isLoginView ? "current-password" : "new-password" }),
                            React.createElement("button", { type: "button", onClick: () => setIsKeyVisible(!isKeyVisible), className: "absolute inset-y-0 right-0 flex items-center pr-3 text-neutral-400 hover:text-neutral-200", "aria-label": isKeyVisible ? 'Hide password' : 'Show password' }, isKeyVisible ? React.createElement(EyeOffIcon, { className: "h-5 w-5" }) : React.createElement(EyeIcon, { className: "h-5 w-5" })))),
                    error && React.createElement("p", { className: "mt-2 text-sm text-red-400 text-center" }, error),
                    React.createElement("div", null,
                        React.createElement("button", { type: "submit", disabled: isLoading || !username.trim() || !password.trim(), className: "w-full inline-flex justify-center items-center px-6 py-3 border border-transparent text-base font-medium rounded-md shadow-sm text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500 disabled:bg-neutral-700 disabled:text-neutral-400 disabled:cursor-not-allowed" }, isLoading ? (React.createElement(React.Fragment, null,
                            React.createElement("svg", { className: "animate-spin -ml-1 mr-3 h-5 w-5 text-white", xmlns: "http://www.w3.org/2000/svg", fill: "none", viewBox: "0 0 24 24" },
                                React.createElement("circle", { className: "opacity-25", cx: "12", cy: "12", r: "10", stroke: "currentColor", strokeWidth: "4" }),
                                React.createElement("path", { className: "opacity-75", fill: "currentColor", d: "M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" })),
                            isLoginView ? 'Logging in...' : 'Signing up...')) : (isLoginView ? 'Log In' : 'Create Account')))),
                React.createElement("div", { className: "mt-6 text-center text-sm" },
                    React.createElement("button", { onClick: toggleView, className: "font-medium text-purple-400 hover:text-purple-300" }, isLoginView ? "Don't have an account? Sign Up" : 'Already have an account? Log In'))))));
};
// ==================================================================================
// --- START OF components/CameraMovementSelector.tsx ---
// ==================================================================================
const CameraMovementSelector = ({ selectedMovement, onSelectMovement, disabled }) => {
    const movements = [
        { name: 'Static', description: 'No camera movement, fixed shot' }, { name: 'Pan', description: 'Horizontal camera rotation' }, { name: 'Tilt', description: 'Vertical camera rotation' }, { name: 'Zoom', description: 'Move closer or further from subject' }, { name: 'Dolly', description: 'Camera moves forward/backward on tracks' }, { name: 'Truck', description: 'Camera moves left/right parallel to subject' }, { name: 'Pedestal', description: 'Camera moves up/down vertically' }, { name: 'Arc', description: 'Camera moves in circular path around subject' }, { name: 'Follow', description: 'Camera follows subject movement' }, { name: 'Handheld', description: 'Organic, slightly shaky movement' }, { name: 'Steadicam', description: 'Smooth, fluid movement' }, { name: 'Crane', description: 'High angle sweeping movement' }, { name: 'Drone', description: 'Aerial perspective movement' },
    ];
    return (React.createElement("div", null,
        React.createElement("label", { className: "flex items-center text-sm font-semibold text-neutral-300 mb-2" },
            React.createElement(CameraIcon, { className: "h-5 w-5 mr-2" }),
            "Camera Movement"),
        React.createElement("div", { className: "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2" }, movements.map((movement) => (React.createElement("button", { key: movement.name, type: "button", onClick: () => onSelectMovement(movement.name), disabled: disabled, className: `p-3 rounded-lg text-left transition-all duration-200 h-full ${selectedMovement === movement.name ? 'bg-purple-800/40 border-2 border-purple-500 ring-2 ring-purple-500/20' : 'bg-neutral-800 border border-neutral-600 hover:bg-neutral-700 hover:border-neutral-500'} ${disabled ? 'opacity-50 cursor-not-allowed' : ''} focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900 focus-visible:ring-purple-500`, "aria-pressed": selectedMovement === movement.name },
            React.createElement("p", { className: "font-semibold text-neutral-100 text-sm" }, movement.name),
            React.createElement("p", { className: "text-xs text-neutral-400 mt-1" }, movement.description)))))));
};
// ==================================================================================
// --- START OF components/GalleryItem.tsx ---
// ==================================================================================
const GalleryItemComponent = ({ item, onView, onDelete, directoryHandle }) => {
    const [objectUrl, setObjectUrl] = useState(null);
    useEffect(() => {
        let url = null;
        if (item.thumbnailUrl) {
            setObjectUrl(item.thumbnailUrl);
        }
        else if (item.blob) {
            url = URL.createObjectURL(item.blob);
            setObjectUrl(url);
        }
        return () => {
            if (url) {
                URL.revokeObjectURL(url);
            }
        };
    }, [item]);
    const handleDownload = async (e) => {
        e.stopPropagation();
        const url = URL.createObjectURL(item.blob);
        const filename = item.prompt.substring(0, 20).replace(/\s/g, '_') || `gallery-item-${item.id}`;
        try {
            await downloadFile(url, filename, directoryHandle);
        }
        finally {
            URL.revokeObjectURL(url);
        }
    };
    const handleDelete = (e) => {
        e.stopPropagation();
        onDelete();
    };
    const Icon = item.type === 'video' ? VideoIcon : ImageIcon;
    return (React.createElement("div", { className: "group relative aspect-video bg-neutral-800 rounded-lg overflow-hidden border border-neutral-700 shadow-md cursor-pointer transition-all duration-300 hover:border-purple-500 hover:shadow-lg hover:shadow-purple-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500", onClick: onView, tabIndex: 0, onKeyDown: (e) => { if (e.key === 'Enter')
            onView(); } },
        objectUrl ? (React.createElement("img", { src: objectUrl, alt: item.prompt, className: "w-full h-full object-cover" })) : (React.createElement("div", { className: "w-full h-full flex items-center justify-center bg-neutral-700" },
            React.createElement(Icon, null))),
        React.createElement("div", { className: "absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex flex-col justify-between p-3" },
            React.createElement("div", { className: "flex justify-end space-x-2" },
                React.createElement("button", { onClick: handleDownload, className: "p-2 bg-black/50 rounded-full text-white hover:bg-purple-600 transition", "aria-label": "Download" },
                    React.createElement(DownloadIcon, { className: "h-5 w-5" })),
                React.createElement("button", { onClick: handleDelete, className: "p-2 bg-black/50 rounded-full text-white hover:bg-red-600 transition", "aria-label": "Delete" },
                    React.createElement(DeleteIcon, { className: "h-5 w-5" }))),
            React.createElement("p", { className: "text-xs text-white/90 line-clamp-2" }, item.prompt))));
};
// ==================================================================================
// --- START OF components/Gallery.tsx ---
// ==================================================================================
const Gallery = ({ items, onViewItem, onDeleteItem, directoryHandle }) => {
    if (items.length === 0) {
        return (React.createElement("div", { className: "mt-6 flex flex-col items-center justify-center text-center py-20 bg-neutral-800/50 rounded-lg border border-neutral-700" },
            React.createElement(GalleryIcon, null),
            React.createElement("h2", { className: "mt-4 text-xl font-semibold text-neutral-200" }, "Your Gallery is Empty"),
            React.createElement("p", { className: "mt-1 text-neutral-400" }, "Generated videos and images will appear here.")));
    }
    return (React.createElement("div", { className: "mt-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6" }, items.map((item) => (React.createElement(GalleryItemComponent, { key: item.id, item: item, onView: () => onViewItem(item), onDelete: () => onDeleteItem(item.id), directoryHandle: directoryHandle })))));
};
// ==================================================================================
// --- START OF components/GalleryViewerModal.tsx ---
// ==================================================================================
const GalleryViewerModal = ({ item, onClose, onDelete, directoryHandle }) => {
    const [objectUrl, setObjectUrl] = useState(null);
    const [isCopied, setIsCopied] = useState(false);
    useEffect(() => {
        if (item && item.blob) {
            const url = URL.createObjectURL(item.blob);
            setObjectUrl(url);
            return () => {
                URL.revokeObjectURL(url);
                setObjectUrl(null);
            };
        }
    }, [item]);
    if (!item)
        return null;
    const handleDownload = () => {
        if (!objectUrl)
            return;
        const filename = item.prompt.substring(0, 30).replace(/\s/g, '_') || `gallery-item-${item.id}`;
        downloadFile(objectUrl, filename, directoryHandle);
    };
    const handleDelete = () => {
        onDelete(item.id);
    };
    const handleCopyPrompt = async () => {
        if (isCopied)
            return;
        try {
            await navigator.clipboard.writeText(item.prompt);
            setIsCopied(true);
            setTimeout(() => setIsCopied(false), 2000);
        }
        catch (err) {
            console.error("Failed to copy prompt:", err);
        }
    };
    return (React.createElement(Modal, { isOpen: !!item, onClose: onClose, title: item.type === 'video' ? 'Video Viewer' : 'Image Viewer', size: "xl" },
        React.createElement("div", { className: "flex flex-col lg:flex-row gap-6" },
            React.createElement("div", { className: "flex-grow w-full lg:w-2/3 bg-gray-900 rounded-lg flex items-center justify-center aspect-video" }, objectUrl && (item.type === 'video'
                ? React.createElement("video", { src: objectUrl, controls: true, autoPlay: true, loop: true, className: "max-h-full max-w-full" })
                : React.createElement("img", { src: objectUrl, alt: item.prompt, className: "max-h-full max-w-full object-contain" }))),
            React.createElement("div", { className: "w-full lg:w-1/3 flex flex-col space-y-4" },
                React.createElement("div", null,
                    React.createElement("label", { htmlFor: "prompt-display", className: "block text-sm font-semibold text-neutral-300 mb-1" }, "Prompt"),
                    React.createElement("div", { className: "relative" },
                        React.createElement("textarea", { id: "prompt-display", readOnly: true, value: item.prompt, className: "block w-full h-28 bg-neutral-700 border border-neutral-600 rounded-md py-2 px-3 text-neutral-300 sm:text-sm resize-none" }),
                        React.createElement("button", { onClick: handleCopyPrompt, className: `absolute top-2 right-2 p-1.5 rounded-md text-neutral-300 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 ${isCopied ? 'bg-green-500 text-white' : 'bg-neutral-600 hover:bg-neutral-500'}`, "aria-label": isCopied ? 'Copied' : 'Copy prompt' }, isCopied ? React.createElement(SaveIcon, { className: "h-4 w-4 text-white" }) : React.createElement(CopyIcon, { className: "h-4 w-4" })))),
                React.createElement("div", null,
                    React.createElement("h3", { className: "text-sm font-semibold text-neutral-300 mb-2" }, "Details"),
                    React.createElement("div", { className: "text-sm space-y-1 bg-neutral-700/50 p-3 rounded-md" },
                        React.createElement("p", { className: "text-neutral-300" },
                            React.createElement("strong", { className: "font-medium text-neutral-400" }, "Model:"),
                            " ",
                            item.model),
                        React.createElement("p", { className: "text-neutral-300" },
                            React.createElement("strong", { className: "font-medium text-neutral-400" }, "Aspect Ratio:"),
                            " ",
                            item.aspectRatio),
                        item.resolution && React.createElement("p", { className: "text-neutral-300" },
                            React.createElement("strong", { className: "font-medium text-neutral-400" }, "Resolution:"),
                            " ",
                            item.resolution))),
                React.createElement("div", { className: "flex-grow flex flex-col justify-end space-y-3 pt-4" },
                    React.createElement("button", { onClick: handleDownload, className: "w-full inline-flex justify-center items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500" },
                        React.createElement(DownloadIcon, { className: "h-5 w-5 mr-2" }),
                        " Download"),
                    React.createElement("button", { onClick: handleDelete, className: "w-full inline-flex justify-center items-center px-4 py-2 border border-red-500/50 text-sm font-medium rounded-md text-red-400 bg-red-500/10 hover:bg-red-500/20 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-red-500" },
                        React.createElement(DeleteIcon, { className: "h-5 w-5 mr-2" }),
                        " Delete"))))));
};
// ==================================================================================
// --- START OF components/Header.tsx ---
// ==================================================================================
const Header = ({ onOpenSettings, onLogout, username }) => {
    return (React.createElement("header", { className: "py-6 relative flex justify-between items-center" },
        React.createElement("div", { className: "absolute left-0" },
            React.createElement("p", { className: "text-sm text-neutral-400" },
                "Welcome, ",
                React.createElement("span", { className: "font-bold text-neutral-200" }, username))),
        React.createElement("div", { className: "text-center flex-grow" },
            React.createElement("h1", { className: "text-4xl sm:text-5xl font-black text-transparent bg-clip-text bg-gradient-to-r from-purple-600 to-pink-500 tracking-wide", style: { textShadow: '2px 2px 4px rgba(0,0,0,0.4)' } }, "VIDEO & IMAGE GENERATOR")),
        React.createElement("div", { className: "flex items-center space-x-2" },
            React.createElement("button", { onClick: onOpenSettings, className: "p-2 rounded-full text-neutral-400 hover:bg-neutral-700 hover:text-neutral-100 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-900 focus:ring-purple-500", "aria-label": "Open settings" },
                React.createElement(SettingsIcon, { className: "h-6 w-6" })),
            React.createElement("button", { onClick: onLogout, className: "p-2 rounded-full text-neutral-400 hover:bg-neutral-700 hover:text-neutral-100 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-900 focus:ring-purple-500", "aria-label": "Logout" },
                React.createElement(LogoutIcon, { className: "h-6 w-6" })))));
};
// ==================================================================================
// --- START OF components/ImageDisplay.tsx ---
// ==================================================================================
const ImageDisplay = ({ imageData, isLoading, loadingMessage, progress, error, downloadFilename, directoryHandle }) => {
    const handleDownload = () => {
        if (!(imageData === null || imageData === void 0 ? void 0 : imageData.imageUrl))
            return;
        downloadFile(imageData.imageUrl, downloadFilename, directoryHandle);
    };
    if (isLoading) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
            React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center p-8" },
                React.createElement(LoadingAnimation, { progress: progress }),
                React.createElement("p", { className: "mt-8 text-lg font-semibold text-neutral-100" }, "Generating Image"),
                React.createElement("p", { className: "mt-1 text-neutral-400 min-h-[20px]" }, loadingMessage))));
    }
    if (error) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
            React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center bg-red-900/30 p-4 rounded-lg border border-red-800" },
                React.createElement("p", { className: "text-lg font-semibold text-red-400" }, "An Error Occurred"),
                React.createElement("p", { className: "mt-2 text-neutral-300 text-sm" }, error))));
    }
    if (imageData) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm p-4 space-y-4 animate-in fade-in-0" },
            React.createElement("div", { className: "w-full bg-black rounded-md overflow-hidden flex justify-center" },
                React.createElement("img", { src: imageData.imageUrl, alt: imageData.text || 'Generated by Gemini', className: "max-h-[60vh] object-contain" })),
            imageData.text && React.createElement("p", { className: "text-sm text-neutral-300 px-1" }, imageData.text),
            React.createElement("button", { onClick: handleDownload, className: "w-full inline-flex justify-center items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500" }, "Download Image")));
    }
    return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
        React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center" },
            React.createElement(ImageIcon, null),
            React.createElement("p", { className: "mt-4 text-lg font-semibold text-neutral-400" }, "Your generated image will appear here"),
            React.createElement("p", { className: "mt-1 text-sm text-neutral-500" }, "Fill out the form and click \"Generate\""))));
};
// ==================================================================================
// --- START OF components/ImageUploader.tsx ---
// ==================================================================================
const SingleUploader = ({ onImageSelect, image, disabled }) => {
    const fileInputRef = useRef(null);
    const [preview, setPreview] = useState(null);
    useEffect(() => {
        if (image) {
            setPreview(`data:${image.mimeType};base64,${image.base64}`);
        }
        else {
            setPreview(null);
            if (fileInputRef.current) {
                fileInputRef.current.value = '';
            }
        }
    }, [image]);
    const handleUploaderClick = () => {
        if (!disabled && fileInputRef.current) {
            fileInputRef.current.click();
        }
    };
    const handleFileChange = (event) => {
        var _a;
        const file = (_a = event.target.files) === null || _a === void 0 ? void 0 : _a[0];
        if (file) {
            if (!file.type.startsWith('image/')) {
                alert('Please select an image file.');
                return;
            }
            const reader = new FileReader();
            reader.onloadend = () => {
                var _a;
                const result = reader.result;
                setPreview(result);
                const [header, base64Data] = result.split(',');
                if (header && base64Data) {
                    const mimeType = (_a = header.match(/:(.*?);/)) === null || _a === void 0 ? void 0 : _a[1];
                    if (mimeType) {
                        onImageSelect({ base64: base64Data, mimeType });
                    }
                }
            };
            reader.readAsDataURL(file);
        }
    };
    const removeImage = () => {
        setPreview(null);
        onImageSelect(null);
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };
    return (React.createElement("div", null,
        React.createElement("label", { className: "block text-sm font-semibold text-neutral-300 mb-2" }, "Reference Image (Optional)"),
        React.createElement("div", { className: `mt-1 flex items-center justify-center px-6 pt-5 pb-6 border-2 border-neutral-600 border-dashed rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-800 focus-visible:ring-purple-500 ${!preview && !disabled ? 'cursor-pointer hover:border-purple-400' : ''}`, onClick: !preview ? handleUploaderClick : undefined, role: !preview ? "button" : undefined, tabIndex: !preview && !disabled ? 0 : -1, onKeyDown: (e) => {
                if (!preview && !disabled && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleUploaderClick();
                }
            }, "aria-label": !preview ? "Upload reference image" : undefined },
            preview ? (React.createElement("div", { className: "text-center" },
                React.createElement("img", { src: preview, alt: "Image preview", className: "mx-auto h-24 w-auto rounded-md" }),
                React.createElement("button", { type: "button", onClick: removeImage, className: "mt-2 text-sm text-red-500 hover:text-red-600 disabled:opacity-50 transition-colors", disabled: disabled }, "Remove Image"))) : (React.createElement("div", { className: "space-y-1 text-center pointer-events-none" },
                React.createElement(UploadIcon, null),
                React.createElement("div", { className: "flex justify-center text-sm text-neutral-400" },
                    React.createElement("p", null, "or drag and drop")),
                React.createElement("p", { className: "text-xs text-neutral-500" }, "PNG, JPG, GIF up to 10MB"))),
            React.createElement("input", { id: "file-upload-single", name: "file-upload-single", type: "file", className: "sr-only", onChange: handleFileChange, ref: fileInputRef, disabled: disabled, accept: "image/*" }))));
};
const MultiUploader = ({ onImagesSelect, onImageRemove, images, disabled }) => {
    const fileInputRef = useRef(null);
    const MAX_IMAGES = 10;
    const handleUploaderClick = () => {
        if (!disabled && fileInputRef.current) {
            fileInputRef.current.click();
        }
    };
    const handleFileChange = (event) => {
        const files = event.target.files;
        if (!files)
            return;
        const remainingSlots = MAX_IMAGES - images.length;
        if (remainingSlots <= 0) {
            alert(`You have reached the maximum of ${MAX_IMAGES} images.`);
            return;
        }
        const filesToProcess = Array.from(files).slice(0, remainingSlots).filter(file => file.type.startsWith('image/'));
        if (files.length > remainingSlots) {
            alert(`You can only add ${remainingSlots} more image(s). ${filesToProcess.length} image(s) will be added.`);
        }
        if (filesToProcess.length === 0)
            return;
        const newImages = [];
        let processedCount = 0;
        filesToProcess.forEach(file => {
            const reader = new FileReader();
            reader.onloadend = () => {
                var _a;
                const result = reader.result;
                const [header, base64Data] = result.split(',');
                if (header && base64Data) {
                    const mimeType = (_a = header.match(/:(.*?);/)) === null || _a === void 0 ? void 0 : _a[1];
                    if (mimeType)
                        newImages.push({ base64: base64Data, mimeType });
                }
                processedCount++;
                if (processedCount === filesToProcess.length) {
                    onImagesSelect(newImages);
                    if (fileInputRef.current)
                        fileInputRef.current.value = '';
                }
            };
            reader.readAsDataURL(file);
        });
    };
    return (React.createElement("div", null,
        React.createElement("label", { className: "block text-sm font-semibold text-neutral-300 mb-2" }, `Reference Images (${images.length}/${MAX_IMAGES})`),
        images.length > 0 && (React.createElement("div", { className: "grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2 mb-2 p-2 border border-neutral-700 rounded-md bg-neutral-900/50" }, images.map((image, index) => (React.createElement("div", { key: index, className: "relative group aspect-square" },
            React.createElement("img", { src: `data:${image.mimeType};base64,${image.base64}`, alt: `Reference ${index + 1}`, className: "w-full h-full object-cover rounded-md border border-neutral-600" }),
            React.createElement("button", { type: "button", onClick: () => onImageRemove(index), className: "absolute top-1 right-1 p-0.5 bg-black/60 rounded-full text-white opacity-0 group-hover:opacity-100 hover:bg-red-600 transition-all focus:opacity-100 disabled:opacity-50", disabled: disabled, "aria-label": `Remove image ${index + 1}` },
                React.createElement(CloseIcon, { className: "w-4 h-4" }))))))),
        images.length < MAX_IMAGES && (React.createElement("div", { className: `mt-1 flex items-center justify-center px-6 pt-5 pb-6 border-2 border-neutral-600 border-dashed rounded-md transition-colors ${!disabled ? 'cursor-pointer hover:border-purple-400' : ''}`, onClick: handleUploaderClick, role: "button", tabIndex: !disabled ? 0 : -1, onKeyDown: (e) => {
                if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleUploaderClick();
                }
            }, "aria-label": "Upload reference images" },
            React.createElement("div", { className: "space-y-1 text-center pointer-events-none" },
                React.createElement(UploadIcon, null),
                React.createElement("div", { className: "flex justify-center text-sm text-neutral-400" },
                    React.createElement("p", null, `Upload up to ${MAX_IMAGES} images`)),
                React.createElement("p", { className: "text-xs text-neutral-500" }, "PNG, JPG, GIF up to 10MB each")),
            React.createElement("input", { id: "file-upload-multi", name: "file-upload-multi", type: "file", multiple: true, className: "sr-only", onChange: handleFileChange, ref: fileInputRef, disabled: disabled, accept: "image/*" })))));
};
const ImageUploader = (props) => {
    if (props.multiple) {
        return React.createElement(MultiUploader, { ...props });
    }
    const singleProps = props;
    return React.createElement(SingleUploader, { ...singleProps });
};
// ==================================================================================
// --- START OF components/OptionsSelector.tsx ---
// ==================================================================================
const CustomSelect = ({ id, label, value, options, onChange, disabled, optionNames }) => (React.createElement("div", null,
    React.createElement("label", { htmlFor: id, className: "block text-sm font-semibold text-neutral-300 mb-2" }, label),
    React.createElement("div", { className: "relative" },
        React.createElement("select", { id: id, value: value, onChange: (e) => onChange(e.target.value), disabled: disabled, className: "block w-full appearance-none rounded-md border border-neutral-600 bg-neutral-800 py-2 pl-3 pr-10 text-neutral-100 shadow-sm transition focus:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-50 sm:text-sm" }, options.map(opt => React.createElement("option", { key: opt, value: opt }, (optionNames === null || optionNames === void 0 ? void 0 : optionNames[opt]) || opt))),
        React.createElement("div", { className: "pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-neutral-500" },
            React.createElement(ChevronDownIcon, { className: "h-4 w-4" })))));
const OptionsSelector = ({ options, setOptions, disabled, activeTab, images }) => {
    const imageAspectRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'];
    const videoAspectRatios = ['16:9', '9:16'];
    const aspectRatios = activeTab === 'image' ? imageAspectRatios : videoAspectRatios;
    const videoModels = ['veo-2.0-generate-001', 'veo-2.0-hd-generate-001', 'veo-2.0-fast-generate-001'];
    const imageModels = ['imagen-4.0-generate-001', 'imagen-3.0-generate-001', 'imagen-4.0-photorealistic-generate-001', 'gemini-2.5-flash-image-preview'];
    const resolutions = ['720p', '1080p'];
    const videoModelNames = { 
        'veo-2.0-generate-001': 'Veo 2.0 (Standard)',
        'veo-2.0-hd-generate-001': 'Veo 2.0 (HD)',
        'veo-2.0-fast-generate-001': 'Veo 2.0 (Fast)',
    };
    const imageModelNames = { 
        'imagen-4.0-generate-001': 'Imagen 4.0',
        'imagen-3.0-generate-001': 'Imagen 3.0',
        'imagen-4.0-photorealistic-generate-001': 'Imagen 4.0 (Photo)',
        'gemini-2.5-flash-image-preview': 'Nano Banana (Editing)',
    };
    const handleOptionChange = (key, value) => {
        setOptions({ ...options, [key]: value });
    };
    if (activeTab === 'image') {
        const isEditing = images.length > 0;
        const selectableModels = isEditing ? imageModels : imageModels.filter(m => m !== 'gemini-2.5-flash-image-preview');
        return (React.createElement("div", { className: "space-y-6" },
            React.createElement(CustomSelect, { id: "image-model", label: "Image Model", value: options.imageModel, options: selectableModels, optionNames: imageModelNames, onChange: (value) => handleOptionChange('imageModel', value), disabled: disabled || isEditing }),
            React.createElement(CustomSelect, { id: "aspect-ratio", label: "Aspect Ratio", value: options.aspectRatio, options: aspectRatios, onChange: (value) => handleOptionChange('aspectRatio', value), disabled: disabled })));
    }
    return (React.createElement("div", { className: "space-y-6" },
        React.createElement(CustomSelect, { id: "video-model", label: "Video Model", value: options.videoModel, options: videoModels, optionNames: videoModelNames, onChange: (value) => handleOptionChange('videoModel', value), disabled: disabled }),
        React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-6" },
            React.createElement(CustomSelect, { id: "aspect-ratio", label: "Aspect Ratio", value: options.aspectRatio, options: aspectRatios, onChange: (value) => handleOptionChange('aspectRatio', value), disabled: disabled }),
            React.createElement(CustomSelect, { id: "resolution", label: "Resolution", value: options.resolution, options: resolutions, onChange: (value) => handleOptionChange('resolution', value), disabled: disabled }))));
};
// ==================================================================================
// --- START OF components/PromptInput.tsx ---
// ==================================================================================
const PromptInput = ({ prompt, setPrompt, disabled }) => {
    const handleKeyDown = (e) => {
        var _a;
        if (e.key === 'Enter' && !e.shiftKey && !disabled) {
            e.preventDefault();
            (_a = e.currentTarget.form) === null || _a === void 0 ? void 0 : _a.requestSubmit();
        }
    };
    return (React.createElement("div", null,
        React.createElement("label", { htmlFor: "prompt", className: "block text-sm font-semibold text-neutral-300 mb-2" }, "Prompt"),
        React.createElement("textarea", { id: "prompt", rows: 5, className: "block w-full bg-neutral-800 border border-neutral-600 rounded-md shadow-sm py-2 px-3 text-neutral-100 placeholder-neutral-500 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 sm:text-sm disabled:opacity-50 transition", placeholder: "A cinematic shot of a futuristic city at sunset, with flying cars zipping between skyscrapers...", value: prompt, onChange: (e) => setPrompt(e.target.value), onKeyDown: handleKeyDown, disabled: disabled })));
};
// ==================================================================================
// --- START OF components/SettingsModal.tsx ---
// ==================================================================================
const SettingsModal = ({ isOpen, onClose, settings, onSettingsChange, directoryHandle, onSelectDirectory }) => {
    const isFileSystemAccessSupported = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
    return (React.createElement(Modal, { isOpen: isOpen, onClose: onClose, title: "Settings" },
        React.createElement("div", { className: "space-y-6" },
            React.createElement("div", null,
                React.createElement("h3", { className: "text-md font-medium text-neutral-200 mb-2" }, "Download Options"),
                React.createElement("div", { className: "space-y-4" },
                    React.createElement("div", null,
                        React.createElement("label", { htmlFor: "filename", className: "block text-sm font-medium text-neutral-400 mb-1" }, "Default Filename"),
                        React.createElement("input", { type: "text", id: "filename", value: settings.defaultFilename, onChange: (e) => onSettingsChange({ ...settings, defaultFilename: e.target.value }), className: "block w-full bg-neutral-700 border border-neutral-600 rounded-md shadow-sm py-2 px-3 text-neutral-100 placeholder-neutral-500 focus:outline-none focus:ring-2 focus:ring-purple-500 sm:text-sm", placeholder: "generated-video" })),
                    React.createElement("div", null,
                        React.createElement("label", { className: "block text-sm font-medium text-neutral-400 mb-1" }, "Download Folder"),
                        React.createElement("div", { className: "flex items-center space-x-3" },
                            React.createElement("button", { type: "button", onClick: onSelectDirectory, disabled: !isFileSystemAccessSupported, className: "px-4 py-2 border border-neutral-600 text-sm font-medium rounded-md text-neutral-300 bg-neutral-700 hover:bg-neutral-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500 disabled:opacity-50 disabled:cursor-not-allowed" }, "Select Folder"),
                            React.createElement("p", { className: "text-sm text-neutral-400 truncate flex-1" }, directoryHandle ? `Selected: ${directoryHandle.name}` : 'Browser default')),
                        !isFileSystemAccessSupported && React.createElement("p", { className: "text-xs text-neutral-500 mt-2" }, "Your browser does not support selecting a download folder.")))))));
};
// ==================================================================================
// --- START OF components/VideoPlayer.tsx ---
// ==================================================================================
const VideoPlayer = ({ videoUrl, isLoading, loadingMessage, progress, error, downloadFilename, directoryHandle }) => {
    const handleDownload = () => {
        downloadFile(videoUrl, downloadFilename, directoryHandle);
    };
    if (isLoading) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
            React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center p-8" },
                React.createElement(LoadingAnimation, { progress: progress }),
                React.createElement("p", { className: "mt-8 text-lg font-semibold text-neutral-100" }, "Generating Video"),
                React.createElement("p", { className: "mt-1 text-neutral-400 min-h-[20px]" }, loadingMessage))));
    }
    if (error) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
            React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center bg-red-900/30 p-4 rounded-lg border border-red-800" },
                React.createElement("p", { className: "text-lg font-semibold text-red-400" }, "An Error Occurred"),
                React.createElement("p", { className: "mt-2 text-neutral-300 text-sm" }, error))));
    }
    if (videoUrl) {
        return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm p-4 space-y-4 animate-in fade-in-0" },
            React.createElement("div", { className: "w-full aspect-video bg-black rounded-md overflow-hidden" },
                React.createElement("video", { key: videoUrl, src: videoUrl, controls: true, autoPlay: true, loop: true, className: "w-full h-full object-contain" })),
            React.createElement("button", { onClick: handleDownload, className: "w-full inline-flex justify-center items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500" }, "Download Video")));
    }
    return (React.createElement("div", { className: "w-full bg-neutral-800/50 rounded-lg border border-neutral-700 shadow-sm flex items-center justify-center min-h-[300px] p-2" },
        React.createElement("div", { className: "flex flex-col items-center justify-center h-full text-center" },
            React.createElement(VideoIcon, null),
            React.createElement("p", { className: "mt-4 text-lg font-semibold text-neutral-400" }, "Your generated video will appear here"),
            React.createElement("p", { className: "mt-1 text-sm text-neutral-500" }, "Fill out the form and click \"Generate\""))));
};
// ==================================================================================
// --- START OF App.tsx ---
// ==================================================================================
const TabButton = ({ label, isActive, onClick }) => (React.createElement("button", { onClick: onClick, role: "tab", "aria-selected": isActive, className: `px-4 py-2 text-sm font-medium rounded-t-lg focus:outline-none transition-colors focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900 ${isActive ? 'bg-neutral-800 border-b-2 border-purple-500 text-neutral-100' : 'text-neutral-400 hover:bg-neutral-700/60 hover:text-neutral-200'}` }, label));
const initialLoadingState = { message: '', progress: 0 };
const AppContainer = () => {
    const [videoPrompt, setVideoPrompt] = useState('');
    const [imagePrompt, setImagePrompt] = useState('');
    const [options, setOptions] = useState({
        aspectRatio: '16:9', resolution: '1080p', duration: 5, videoModel: 'veo-2.0-generate-001', imageModel: 'imagen-4.0-generate-001', cameraMovement: 'Static',
    });
    const [lastImagenModel, setLastImagenModel] = useState('imagen-4.0-generate-001');
    const [generatedVideoUrl, setGeneratedVideoUrl] = useState(null);
    const [generating, setGenerating] = useState({ video: false, image: false });
    const [videoLoading, setVideoLoading] = useState(initialLoadingState);
    const [imageLoading, setImageLoading] = useState(initialLoadingState);
    const [videoError, setVideoError] = useState(null);
    const [imageError, setImageError] = useState(null);
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [settings, setSettings] = useState(() => {
        try {
            const storedSettings = localStorage.getItem('gemini-app-settings');
            const parsed = storedSettings ? JSON.parse(storedSettings) : {};
            return { defaultFilename: parsed.defaultFilename || 'gemini-generated' };
        }
        catch (e) {
            console.error("Could not parse settings from localStorage", e);
            return { defaultFilename: 'gemini-generated' };
        }
    });
    const [directoryHandle, setDirectoryHandle] = useState(null);
    const [activeTab, setActiveTab] = useState('video');
    const [generatedImage, setGeneratedImage] = useState(null);
    const [videoReferenceImage, setVideoReferenceImage] = useState(null);
    const [imageReferenceImages, setImageReferenceImages] = useState([]);
    const { galleryItems, addItem, deleteItem } = useGallery();
    const [viewingItem, setViewingItem] = useState(null);
    const [currentUser, setCurrentUser] = useState(null);
    useEffect(() => {
        const user = getCurrentUser();
        if (user) {
            setCurrentUser(user);
        }
    }, []);
    useEffect(() => {
        try {
            const settingsToStore = { defaultFilename: settings.defaultFilename };
            localStorage.setItem('gemini-app-settings', JSON.stringify(settingsToStore));
        }
        catch (e) {
            console.error("Could not save settings to localStorage", e);
        }
    }, [settings]);
    useEffect(() => {
        if (activeTab === 'image') {
            if (imageReferenceImages.length > 0) {
                if (options.imageModel !== 'gemini-2.5-flash-image-preview') {
                    setLastImagenModel(options.imageModel);
                }
                setOptions(prev => ({ ...prev, imageModel: 'gemini-2.5-flash-image-preview' }));
            }
            else {
                setOptions(prev => ({ ...prev, imageModel: lastImagenModel }));
            }
        }
    }, [imageReferenceImages, activeTab, options.imageModel, lastImagenModel]);
    const handleLoginSuccess = (user) => {
        setCurrentUser(user);
    };
    const handleLogout = () => {
        logout();
        setCurrentUser(null);
    };
    const handleVideoProgress = useCallback((message, percent) => {
        setVideoLoading(prev => ({ message, progress: percent !== undefined ? percent : prev.progress }));
    }, []);
    const handleImageProgress = useCallback((message, percent) => {
        setImageLoading(prev => ({ message, progress: percent !== undefined ? percent : prev.progress }));
    }, []);
    const handleImagesSelect = (newImages) => {
        setImageReferenceImages(prev => {
            const combined = [...prev, ...newImages];
            return combined.slice(0, 10);
        });
    };
    const handleImageRemove = (indexToRemove) => {
        setImageReferenceImages(prev => prev.filter((_, index) => index !== indexToRemove));
    };
    const handleOptionsChange = (newOptions) => {
        if (newOptions.imageModel !== 'gemini-2.5-flash-image-preview') {
            setLastImagenModel(newOptions.imageModel);
        }
        setOptions(newOptions);
    };
    const handleCameraMovementChange = (movement) => {
        setOptions(prev => ({ ...prev, cameraMovement: movement }));
    };
    const handleSubmit = async (event) => {
        event.preventDefault();
        if (activeTab === 'gallery')
            return;
        const setError = activeTab === 'video' ? setVideoError : setImageError;
        const currentPrompt = activeTab === 'video' ? videoPrompt : imagePrompt;
        if (!currentPrompt.trim()) {
            setError(`A prompt is required for ${activeTab} generation.`);
            return;
        }
        setGenerating(prev => ({ ...prev, [activeTab]: true }));
        if (activeTab === 'video') {
            setVideoError(null);
            setVideoLoading(initialLoadingState);
            if (generatedVideoUrl) {
                URL.revokeObjectURL(generatedVideoUrl);
                setGeneratedVideoUrl(null);
            }
            try {
                const videoUrl = await generateVideo(currentPrompt, options, videoReferenceImage, handleVideoProgress);
                setGeneratedVideoUrl(videoUrl);
                handleVideoProgress("Generating thumbnail...", 100);
                let thumbnailUrl = undefined;
                try {
                    thumbnailUrl = await generateThumbnailFromVideo(videoUrl, options.duration / 2);
                }
                catch (thumbError) {
                    console.error("Could not generate thumbnail:", thumbError);
                }
                const videoBlob = await fetch(videoUrl).then(r => r.blob());
                await addItem({ type: 'video', prompt: currentPrompt, blob: videoBlob, thumbnailUrl, timestamp: Date.now(), model: options.videoModel, aspectRatio: options.aspectRatio, resolution: options.resolution });
            }
            catch (err) {
                const errorMessage = err instanceof Error ? err.message : 'An unknown error occurred.';
                setVideoError(errorMessage);
                console.error(err);
            }
            finally {
                setGenerating(prev => ({ ...prev, video: false }));
            }
        }
        else if (activeTab === 'image') {
            setImageError(null);
            setImageLoading(initialLoadingState);
            setGeneratedImage(null);
            try {
                const imageData = await generateImage(currentPrompt, options, imageReferenceImages, handleImageProgress);
                setGeneratedImage(imageData);
                const imageBlob = dataUrlToBlob(imageData.imageUrl);
                await addItem({ type: 'image', prompt: currentPrompt, blob: imageBlob, thumbnailUrl: imageData.imageUrl, timestamp: Date.now(), model: options.imageModel, aspectRatio: options.aspectRatio });
            }
            catch (err) {
                const errorMessage = err instanceof Error ? err.message : 'An unknown error occurred.';
                setImageError(errorMessage);
                console.error(err);
            }
            finally {
                setGenerating(prev => ({ ...prev, image: false }));
            }
        }
    };
    const handleSelectDirectory = async () => {
        if ('showDirectoryPicker' in window) {
            try {
                const handle = await window.showDirectoryPicker();
                setDirectoryHandle(handle);
            }
            catch (err) {
                console.error('Error selecting directory:', err);
                if (err instanceof Error && err.name !== 'AbortError') {
                    alert('Could not select directory. Please ensure you grant permission.');
                }
            }
        }
    };
    const handleTabChange = (tab) => {
        setActiveTab(tab);
        if (tab === 'video' && !['16:9', '9:16'].includes(options.aspectRatio)) {
            setOptions(prev => ({ ...prev, aspectRatio: '16:9' }));
        }
    };
    if (!currentUser) {
        return React.createElement(AuthPage, { onLoginSuccess: handleLoginSuccess });
    }
    const renderActiveTabContent = () => {
        if (activeTab === 'gallery') {
            return React.createElement(Gallery, { items: galleryItems, onViewItem: setViewingItem, onDeleteItem: (id) => { if (confirm('Are you sure you want to permanently delete this item?')) {
                    deleteItem(id);
                } }, directoryHandle: directoryHandle });
        }
        const currentPrompt = activeTab === 'video' ? videoPrompt : imagePrompt;
        const setCurrentPrompt = activeTab === 'video' ? setVideoPrompt : setImagePrompt;
        const isThisTabRunning = generating[activeTab];
        return (React.createElement("main", { className: "mt-6 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12 items-start" },
            React.createElement("div", { className: "space-y-6" },
                React.createElement("form", { onSubmit: handleSubmit, className: "space-y-6 bg-neutral-800/50 p-6 rounded-lg border border-neutral-700 shadow-lg" },
                    React.createElement(PromptInput, { prompt: currentPrompt, setPrompt: setCurrentPrompt, disabled: isThisTabRunning }),
                    activeTab === 'video' ? (React.createElement(ImageUploader, { onImageSelect: setVideoReferenceImage, image: videoReferenceImage, disabled: isThisTabRunning })) : (React.createElement(ImageUploader, { multiple: true, onImagesSelect: handleImagesSelect, onImageRemove: handleImageRemove, images: imageReferenceImages, disabled: isThisTabRunning })),
                    activeTab === 'video' && (React.createElement(CameraMovementSelector, { selectedMovement: options.cameraMovement, onSelectMovement: handleCameraMovementChange, disabled: isThisTabRunning })),
                    React.createElement(OptionsSelector, { options: options, setOptions: handleOptionsChange, disabled: isThisTabRunning, activeTab: activeTab, images: imageReferenceImages }),
                    React.createElement("button", { type: "submit", disabled: generating[activeTab] || !currentPrompt.trim(), className: "w-full inline-flex justify-center items-center px-6 py-3 border border-transparent text-base font-medium rounded-md shadow-sm text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-neutral-800 focus:ring-purple-500 disabled:bg-neutral-700 disabled:text-neutral-400 disabled:cursor-not-allowed transition-colors" }, isThisTabRunning ? 'Generating...' : `Generate ${activeTab === 'video' ? 'Video' : 'Image'}`))),
            React.createElement("div", { className: "w-full sticky top-8 space-y-4" }, activeTab === 'video' ? (React.createElement(VideoPlayer, { videoUrl: generatedVideoUrl, isLoading: generating.video, loadingMessage: videoLoading.message, progress: videoLoading.progress, error: videoError, downloadFilename: settings.defaultFilename, directoryHandle: directoryHandle })) : (React.createElement(ImageDisplay, { imageData: generatedImage, isLoading: generating.image, loadingMessage: imageLoading.message, progress: imageLoading.progress, error: imageError, downloadFilename: settings.defaultFilename.replace(/video/ig, 'image'), directoryHandle: directoryHandle })))));
    };
    return (React.createElement("div", { className: "min-h-screen font-sans" },
        React.createElement("div", { className: "container mx-auto px-4 py-8 max-w-7xl" },
            React.createElement(Header, { onOpenSettings: () => setIsSettingsOpen(true), onLogout: handleLogout, username: currentUser.username }),
            React.createElement("div", { className: "flex space-x-1 border-b border-neutral-700 mt-8", role: "tablist" },
                React.createElement(TabButton, { label: "Video Generator", isActive: activeTab === 'video', onClick: () => handleTabChange('video') }),
                React.createElement(TabButton, { label: "Image Generator", isActive: activeTab === 'image', onClick: () => handleTabChange('image') }),
                React.createElement(TabButton, { label: "Gallery", isActive: activeTab === 'gallery', onClick: () => handleTabChange('gallery') })),
            renderActiveTabContent(),
            React.createElement(SettingsModal, { isOpen: isSettingsOpen, onClose: () => setIsSettingsOpen(false), settings: settings, onSettingsChange: setSettings, directoryHandle: directoryHandle, onSelectDirectory: handleSelectDirectory }),
            viewingItem && (React.createElement(GalleryViewerModal, { item: viewingItem, onClose: () => setViewingItem(null), onDelete: (id) => { if (confirm('Are you sure you want to permanently delete this item?')) {
                    deleteItem(id);
                    setViewingItem(null);
                } }, directoryHandle: directoryHandle })))));
};
// ==================================================================================
// --- START OF index.tsx rendering logic ---
// ==================================================================================
const rootElement = document.getElementById('root');
if (!rootElement) {
    throw new Error("Could not find root element to mount to");
}
const root = ReactDOM.createRoot(rootElement);
root.render(React.createElement(React.StrictMode, null,
    React.createElement(AppContainer, null)));
