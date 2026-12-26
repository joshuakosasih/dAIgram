import React, { useState, useEffect, useRef } from 'react'
import type { ChangeEvent } from 'react'
import {
  Excalidraw,
  convertToExcalidrawElements,
  CaptureUpdateAction,
  exportToBlob,
  exportToSvg,
  elementsOverlappingBBox,
  useHandleLibrary,
  getCommonBounds
} from '@excalidraw/excalidraw'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'
import { containerAt } from './utils/containerAt'
import type { ExcalidrawImperativeAPI, LibraryItems } from '@excalidraw/excalidraw/types'
import type {
  LibraryPersistedData,
  LibraryPersistenceAdapter
} from '@excalidraw/excalidraw/data/library'
import { cleanElementForExcalidraw, prepareServerScene, assertScenePreserved } from './utils/scene'
import { preloadCanvasFonts } from './utils/fonts'
import { installArrowAutoFinalize } from './utils/arrowFinalize'
import { isCanvasBusy } from './utils/canvasBusy'
import { CommentLayer, CommentPanel } from './components/CommentLayer'
import { withCopiesRelinked } from './utils/duplicates'
import { toolbarBox, toolbarOffsets } from './utils/toolbarOffsets'
import { AiDrawer } from './components/AiDrawer'
import { handedMessage } from './utils/chatHandoff'
import { TableControls } from './components/TableControls'
import { ElementActions } from './components/ElementActions'
import { evidenceOf, evidenceUrl, openSource } from './utils/evidence'
import { withShapeLabelsPlaced } from './utils/shapeLabels'
import { evidenceAt } from './utils/evidenceHit'
import { EvidenceBadges } from './components/EvidenceBadges'
import { DescriptionCards, type Describing } from './components/DescriptionCards'
import { descriptionOf, groupDescribable, withDescription } from './utils/description'
import { FrameLinks } from './components/FrameLinks'
import { createPortal } from 'react-dom'
import { usePanelSlot } from './utils/panelSlot'
import { touch } from './utils/touch'
import { TutorialHint } from './components/TutorialHint'
import { watermarkBox, watermarkSvg } from '../../src/core/watermark'
import { watermarkPng } from './utils/watermarkPng'
import { actionTarget, groupEvidenceTarget, subtextOf, textBackgroundFill, withSubtext, withSubtextsFollowing, withTextBackground, withTextBackgroundsFollowing } from './utils/textParts'
import { tableAt, withLastRowRemoved, withRowAdded } from './utils/tableRows'
import { withParticipantsRestored } from './utils/participants'
import { withPlainBindings } from './utils/bindings'
import type { Table } from './utils/tableRows'
import { linkAt, linkedId } from './utils/links'
import type { View } from './utils/links'
import { glideTo, viewAfter } from './utils/glide'
import { activeFrameId, frameFromHash, hashForFrame, listFrames, nextFrameRect, ownsHash, uniqueFrameName } from './utils/frames'
import type { CommentDraft } from './components/CommentLayer'
import { elementAt, pinPoint, upsertComment } from './utils/comments'
import type { CanvasComment, Point } from './utils/comments'
import type { ServerElement } from './utils/scene'
import { SceneLedger, withDeleted } from './utils/sceneMerge'
import type { Remote, Sent } from './utils/sceneMerge'
import { canvasBaseOf } from './utils/canvasPath'
import { listCanvases } from './utils/canvasesClient'
import type { CanvasInfo } from './utils/canvasesClient'
import { HeaderMenu } from './components/HeaderMenu'
import { openSceneFile, saveSceneFile, showHelp, showSearch } from './utils/fileActions'
import { ExportDialog } from './components/ExportDialog'
import { copyScene } from './utils/scenePicture'
import { FeedbackDialog } from './components/FeedbackDialog'
import type { MenuItem } from './utils/fileActions'
import { CanvasPanel } from './components/CanvasPanel'
import type { Host } from './utils/navLinks'
import { CompactBar } from './components/CompactBar'
import { COMPACT_QUERY, MOUSE_QUERY, TOUCH_QUERY, useMediaQuery } from './utils/useMediaQuery'

const LIBRARY_STORAGE_KEY = 'daigram-library'
const SHAPES_ADDED_KEY = 'daigram-library-shapes'
const FIRST_SHAPES = ['daigram-database', 'daigram-queue', 'daigram-cloud', 'daigram-person']

/**
 * Persists the user's library in this browser.
 *
 * The scene is in-memory by design, but the library is not scene data — it is a
 * user asset: shapes they added themselves, or a pack they installed from
 * libraries.excalidraw.com. Without an adapter the library panel resets to empty
 * on every reload, which makes it useless, and `useHandleLibrary` below needs one
 * to accept installs in the first place.
 */
const libraryAdapter: LibraryPersistenceAdapter = {
  load: () => {
    try {
      const raw = window.localStorage?.getItem(LIBRARY_STORAGE_KEY)
      return raw ? { libraryItems: JSON.parse(raw) } : null
    } catch (error) {
      console.warn('Failed to read library from localStorage:', error)
      return null
    }
  },
  save: (data: LibraryPersistedData) => {
    try {
      window.localStorage?.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(data.libraryItems))
    } catch (error) {
      // Most likely the 5MB quota, which a large icon pack can exceed. The
      // library stays usable for this session; it just will not survive reload.
      console.warn('Failed to save library to localStorage:', error)
    }
  }
}


// Type definitions
type ExcalidrawAPIRefValue = ExcalidrawImperativeAPI;

interface ExportImageOptions {
  background?: boolean;
  dark?: boolean;
  scale?: number;
  padding?: number;
  elementIds?: string[];
  maxDimension?: number;
  frameId?: string;
  embedScene?: boolean;
  watermark?: string;
}

interface WebSocketMessage {
  type: string;
  format?: 'png' | 'svg';
  background?: boolean;
  options?: ExportImageOptions;
  element?: ServerElement;
  elements?: ServerElement[];
  elementId?: string;
  deletedIds?: string[];
  order?: string[];
  from?: string;
  epoch?: number;
  count?: number;
  timestamp?: string;
  source?: string;
  requestId?: string;
  scrollToContent?: boolean;
  scrollToElementId?: string;
  scrollToElementIds?: string[];
  viewportZoomFactor?: number;
  zoom?: number;
  offsetX?: number;
  offsetY?: number;
  ids?: string[];
}

interface ApiResponse {
  success: boolean;
  epoch?: number;
  elements?: ServerElement[];
  element?: ServerElement;
  files?: Record<string, unknown>;
  count?: number;
  error?: string;
  message?: string;
}

type SyncStatus = 'idle' | 'syncing' | 'success' | 'error';
type SceneLoadStatus = 'loading' | 'ready' | 'failed';
const AUTO_SYNC_DEBOUNCE_MS = 1200;
const SCENE_MUTATIONS = new Set([
  'element_created', 'element_updated', 'element_deleted', 'elements_batch_created', 'elements_synced'
]);
// A full scene load makes these obsolete.
const SCENE_UPDATES = new Set([...SCENE_MUTATIONS, 'canvas_cleared']);
// The server's scene changed, so a picture drawn from it is out of date.
const SERVER_SCENE_CHANGES = new Set([...SCENE_UPDATES, 'initial_elements', 'elements_synced', 'files_added']);
// They read the scene, so they must not overtake queued updates. The server stops waiting after 10 s.
const SCENE_REQUESTS = new Set(['set_viewport', 'export_image_request']);
const SCENE_REQUEST_MAX_HOLD_MS = 10_000;
const NO_ANCHORS = new Map<string, Point & { width: number; height: number }>();
// Excalidraw hides its theme toggle once the theme prop is set.
const UI_OPTIONS = { canvasActions: { toggleTheme: true } };

// Excalidraw has one or the other: turning either on turns the other off.
type Snap = 'objects' | 'grid' | 'off'
const snapState = (snap: Snap) => ({ objectsSnapModeEnabled: snap === 'objects', gridModeEnabled: snap === 'grid' })

interface AppProps {
  canvasId: string
  /** The server refuses this page's writes: it views, follows along and exports. */
  readOnly: boolean
  takeElementLink: () => string | null
  /** Null until the host has answered. */
  host: Host | null
  locked: boolean
  onLockedChange: (locked: boolean) => void
  onSwitch: (id: string, frameId?: string) => void
}

// One instance per canvas (see Root.tsx): its timers and requests in flight belong to the canvas it was made for.
function App({ canvasId, readOnly, host, locked: userLocked, onLockedChange, takeElementLink, onSwitch }: AppProps): JSX.Element {
  const locked = userLocked || readOnly
  const [describing, setDescribing] = useState<Describing | null>(null)
  const canvasBase = canvasBaseOf(canvasId)
  const [evidenceTemplate, setEvidenceTemplate] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    setEvidenceTemplate(null)
    fetch(`${canvasBase}/api/evidence`)
      .then(async (response) => (response.ok ? ((await response.json()) as { urlTemplate?: unknown }).urlTemplate : null))
      .then((template) => { if (current && typeof template === 'string') setEvidenceTemplate(template) })
      .catch((error) => console.warn('Could not read where evidence opens:', error))
    return () => { current = false }
  }, [canvasBase])
  const compact = useMediaQuery(COMPACT_QUERY)
  const touchDevice = useMediaQuery(TOUCH_QUERY)
  const hasMouse = useMediaQuery(MOUSE_QUERY)
  const [excalidrawAPI, setExcalidrawAPI] = useState<ExcalidrawAPIRefValue | null>(null)
  // Ref so WS message handlers (captured in stale closures) always see the latest API instance
  const excalidrawAPIRef = useRef<ExcalidrawAPIRefValue | null>(null)
  useEffect(() => {
    excalidrawAPIRef.current = excalidrawAPI
  }, [excalidrawAPI])

  useEffect(() => {
    if (!excalidrawAPI) return
    return installArrowAutoFinalize(excalidrawAPI)
  }, [excalidrawAPI])

  // Handles the `#addLibrary=...` callback that libraries.excalidraw.com sends
  // back after "Add to Excalidraw", and loads/saves the library through the
  // adapter above. Without this hook the Browse-libraries button opens the site
  // and correctly points it back here, but nothing receives what it returns —
  // the install silently does nothing.
  useHandleLibrary({ excalidrawAPI, adapter: libraryAdapter })
  // The shapes and components Excalidraw lacks (a cylinder, a cloud, a person, a table, a lifeline) are added to the Library once
  // each, by id: a deleted one stays deleted, and one added in a later version arrives. Earlier versions stored just "1" for the first four.
  useEffect(() => {
    if (!excalidrawAPI || readOnly) return
    let added: string[] = []
    try {
      const stored: unknown = JSON.parse(window.localStorage?.getItem(SHAPES_ADDED_KEY) ?? '[]')
      added = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : stored ? FIRST_SHAPES : []
    } catch { /* unreadable: every item is offered again */ }
    void fetch(`${canvasBase}/api/shapes/library`, { signal: AbortSignal.timeout(10000) })
      .then((response) => response.json() as Promise<{ libraryItems: Array<{ id: string }> }>)
      .then(async ({ libraryItems }) => {
        const fresh = libraryItems.filter((item) => !added.includes(item.id))
        if (fresh.length === 0) return
        await excalidrawAPI.updateLibrary({ libraryItems: fresh as unknown as LibraryItems, merge: true, openLibraryMenu: false })
        try { window.localStorage?.setItem(SHAPES_ADDED_KEY, JSON.stringify([...new Set([...added, ...libraryItems.map((item) => item.id)])])) } catch { /* per-viewer convenience */ }
      })
      .catch((error) => console.warn('Failed to add the shapes to the library:', error))
  }, [excalidrawAPI])
  const [isConnected, setIsConnected] = useState<boolean>(false)
  const websocketRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light'
    try {
      const saved = window.localStorage?.getItem('daigram-theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch (error) {
      console.warn('Failed to read theme from localStorage:', error)
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  // Sync state management
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle')
  const [signedOut, setSignedOut] = useState(false)
  const everConnected = useRef(false)
  const [canvasName, setCanvasName] = useState('')
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(null)
  const autoSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleAutoSyncRef = useRef<() => void>(() => {})
  const syncInFlightRef = useRef<boolean>(false)
  const suppressAutoSyncCountRef = useRef<number>(0)
  const userInteractedRef = useRef<boolean>(false)
  // What the server holds. Excalidraw calls onChange on every re-render, so autosync runs only when the scene differs from it.
  const ledgerRef = useRef(new SceneLedger())
  // The save in flight. It ends when the server's `elements_synced` for it has been merged.
  const flightRef = useRef<{ from: string; sent: Sent; done: () => void } | null>(null)
  const tabIdRef = useRef(Math.random().toString(36).slice(2))
  const saveCountRef = useRef(0)
  const [sceneRevision, setSceneRevision] = useState(0)
  const deferredSceneMessagesRef = useRef<{ data: WebSocketMessage; at: number }[]>([])
  const flushingDeferredRef = useRef<boolean>(false)
  // Image files the server already holds, so each sync uploads only new ones
  const serverFileIdsRef = useRef<Set<string>>(new Set())
  const lastReportedSelectionRef = useRef<string>('')
  const rememberServerFiles = (files: unknown): void => {
    const list = Array.isArray(files) ? files : Object.values((files as Record<string, unknown>) || {})
    for (const file of list as { id?: unknown }[]) {
      if (typeof file?.id === 'string') serverFileIdsRef.current.add(file.id)
    }
  }
  const [sceneLoadStatus, setSceneLoadStatus] = useState<SceneLoadStatus>('loading')
  const [canvasGone, setCanvasGone] = useState(false)
  const sceneLoadStatusRef = useRef<SceneLoadStatus>('loading')
  const sceneGenerationRef = useRef(0)

  const [comments, setComments] = useState<CanvasComment[]>([])
  const [openCommentId, setOpenCommentId] = useState<string | null>(null)
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null)
  const [commentsPanelOpen, setCommentsPanelOpen] = useState<boolean>(false)
  const [aiOpen, setAiOpen] = useState<boolean>(() => !readOnly && handedMessage(canvasId) !== null)
  const [aiRequest, setAiRequest] = useState<{ id: number; text: string } | null>(null)
  // On a narrow screen the panel covers the canvas, so it starts closed whatever was left open on a wide one.
  const [canvasPanelOpen, setCanvasPanelOpen] = useState<boolean>(() => {
    if (window.matchMedia(COMPACT_QUERY).matches) return false
    // It lists the frames, so a first visit finds it open.
    try { return window.localStorage.getItem('daigram-canvas-panel') !== 'closed' } catch { return true }
  })
  const [showResolvedComments, setShowResolvedComments] = useState<boolean>(false)
  const [commentNotice, setCommentNotice] = useState<string | null>(null)
  const [, setViewTick] = useState<number>(0)
  const [renamingFrameId, setRenamingFrameId] = useState<string | null>(null)
  const [rightClickComments, setRightClickComments] = useState<boolean>(() => {
    try { return window.localStorage.getItem('daigram-right-click') === 'comment' } catch { return false }
  })
  const [dimFrames, setDimFrames] = useState<boolean>(() => {
    try { return window.localStorage.getItem('daigram-dim-frames') !== 'off' } catch { return true }
  })
  const [snap, setSnap] = useState<Snap>(() => {
    try {
      const saved = window.localStorage.getItem('daigram-snap')
      return saved === 'grid' || saved === 'off' ? saved : 'objects'
    } catch { return 'objects' }
  })
  // Set while a key or a click that asks for another snapping is being handled. Excalidraw also changes it on its own, when it
  // clears the canvas or takes in a dropped file, and that is not the user's choice.
  const snapAskedRef = useRef(false)
  const snapAsked = (): void => {
    snapAskedRef.current = true
    setTimeout(() => { snapAskedRef.current = false })
  }
  const viewFrameRef = useRef<number>(0)
  const trackViewRef = useRef<boolean>(false)
  const viewSignatureRef = useRef<string>('')
  const anchoredIdsRef = useRef<Set<string>>(new Set())

  const pauseSceneSync = (status: SceneLoadStatus = 'loading'): number => {
    sceneGenerationRef.current += 1
    sceneLoadStatusRef.current = status
    setSceneLoadStatus(status)
    if (autoSyncTimerRef.current) {
      clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = null
    }
    return sceneGenerationRef.current
  }

  const failSceneLoad = (error: unknown, generation = sceneGenerationRef.current): void => {
    if (generation !== sceneGenerationRef.current) return
    console.error('Scene load failed; backend sync is paused:', error)
    pauseSceneSync('failed')
  }

  const canSyncScene = (): boolean =>
    !readOnly && sceneLoadStatusRef.current === 'ready' && websocketRef.current?.readyState === WebSocket.OPEN

  const applySceneUpdateWithoutAutoSync = (
    api: ExcalidrawImperativeAPI,
    scene: Parameters<ExcalidrawImperativeAPI['updateScene']>[0]
  ): void => {
    suppressAutoSyncCountRef.current += 1
    try {
      api.updateScene(scene)
    } finally {
      setTimeout(() => {
        suppressAutoSyncCountRef.current = Math.max(0, suppressAutoSyncCountRef.current - 1)
      }, 0)
    }
  }

  const hasUnsaved = (api: ExcalidrawImperativeAPI): boolean => ledgerRef.current.changes(api.getSceneElements() as never) !== null

  const openedOnContentRef = useRef(false)
  const applyServerScene = (
    remote: Remote,
    generation: number,
    files?: Record<string, unknown>,
    opts: { refreshDimensions?: boolean; own?: boolean } = {}
  ): void => {
    const api = excalidrawAPIRef.current
    if (!api || generation !== sceneGenerationRef.current) return
    const previous = api.getSceneElementsIncludingDeleted()
    // Prepare everything before replacing the visible scene. restoreElements()
    // can silently filter elements, so both conversion and API readback need checks.
    let prepared: ExcalidrawElement[] = []
    const merge = ledgerRef.current.merge(previous as never, remote, {
      own: opts.own,
      sent: opts.own ? undefined : flightRef.current?.sent,
      prepare: (elements) => (prepared = prepareServerScene(elements.map((e) => cleanElementForExcalidraw(e as never)), opts)) as never
    })
    try {
      if (files) {
        api.addFiles(Object.values(files) as Parameters<typeof api.addFiles>[0])
        rememberServerFiles(files)
      }
      if (merge.scene) {
        applySceneUpdateWithoutAutoSync(api, { elements: merge.scene as never, captureUpdate: CaptureUpdateAction.NEVER })
        assertScenePreserved(prepared, api.getSceneElements())
      }
      merge.commit(api.getSceneElements() as never)
    } catch (error) {
      applySceneUpdateWithoutAutoSync(api, { elements: previous, captureUpdate: CaptureUpdateAction.NEVER })
      throw error
    }
    sceneLoadStatusRef.current = 'ready'
    setSceneLoadStatus('ready')
    // The caller cancelled the pending sync and this update's own onChange is suppressed.
    if (hasUnsaved(api)) setTimeout(() => scheduleAutoSyncRef.current(), 0)
    // After a failed save the server's news can leave nothing to send, and no save would then clear the mark.
    else setSyncStatus((status) => (status === 'error' ? 'idle' : status))
    const link = takeElementLink()
    if (link) {
      // Put the link back so the address bar still shows it
      window.history.replaceState(window.history.state, '', link)
      api.scrollToContent(link, { animate: false })
    } else if (!openedOnContentRef.current) {
      // After the render this load causes: until then the editor is in view mode and has no toolbar.
      setTimeout(() => {
        // Content past the screen or behind the toolbar on first open reads as cut off. Frames keep their own view, unless it would show
        // nothing at all, or the one frame that holds the whole drawing runs past the screen.
        const content = api.getSceneElements()
        const { scrollX, scrollY, zoom, width, height } = api.getAppState()
        // x/y is an arrow's first point, not its corner.
        const onScreen = (e: ExcalidrawElement) => {
          const [x1, y1, x2, y2] = getCommonBounds([e])
          return { left: (x1 + scrollX) * zoom.value, top: (y1 + scrollY) * zoom.value, right: (x2 + scrollX) * zoom.value, bottom: (y2 + scrollY) * zoom.value }
        }
        const boxes = content.map(onScreen)
        const offScreen = boxes.some((b) => b.left < 0 || b.top < 0 || b.right > width || b.bottom > height)
        const bar = toolbarBox()
        const covered = !!bar && boxes.some((b) => b.left < bar.right && b.right > bar.left && b.top < bar.bottom && b.bottom > bar.top)
        // A frame paints no more than its edge, so it only counts when there is nothing else.
        const shapes = content.filter((e) => e.type !== 'frame')
        const blank = !(shapes.length ? shapes : content).map(onScreen).some((b) => b.right > 0 && b.bottom > 0 && b.left < width && b.top < height)
        const frames = content.filter((e) => e.type === 'frame')
        const inside = shapes.filter((e) => !(e.type === 'text' && e.containerId))
        const oneFrame = frames.length === 1 && inside.length > 0 && inside.every((e) => e.frameId === frames[0]!.id)
        if (content.length && (blank || (offScreen && (!frames.length || oneFrame)) || (covered && !frames.length))) {
          // Only covered, not cut off: moved out from under the bar at the same zoom.
          api.scrollToContent(content, { fitToContent: true, viewportZoomFactor: 0.92, animate: false, canvasOffsets: toolbarOffsets(), ...(offScreen ? {} : { maxZoom: zoom.value }) })
        }
      }, 0)
    }
    if (api.getSceneElements().length) openedOnContentRef.current = true
  }

  useEffect(() => {
    return () => {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current)
      }
    }
  }, [])

  const remeasure = (api: ExcalidrawImperativeAPI): void => {
    const current = api.getSceneElements()
    const prepared = prepareServerScene(current, { refreshDimensions: true })
    const relaid = ledgerRef.current.relaying(current as never)
    applySceneUpdateWithoutAutoSync(api, { elements: withDeleted(prepared as never, api.getSceneElementsIncludingDeleted() as never) as never, captureUpdate: CaptureUpdateAction.NEVER })
    relaid(api.getSceneElements() as never)
    if (hasUnsaved(api)) setTimeout(() => scheduleAutoSyncRef.current(), 0)
  }

  // The first scene waits for the Latin fonts (preloadCanvasFonts). Fonts
  // that arrive later, such as CJK subsets or a preload that timed out, find
  // text already measured with a fallback font, which leaves it clipped.
  // Excalidraw itself only redraws then, so re-measure once fonts load.
  useEffect(() => {
    const fontSet = document.fonts
    if (!fontSet?.addEventListener) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const remeasureText = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const api = excalidrawAPIRef.current
        if (!api || sceneLoadStatusRef.current !== 'ready') return
        if (!api.getSceneElements().some(el => el.type === 'text')) return
        try {
          remeasure(api)
        } catch (error) {
          console.warn('Could not re-measure text after fonts loaded:', error)
        }
      }, 50)
    }
    fontSet.addEventListener('loadingdone', remeasureText)
    return () => {
      fontSet.removeEventListener('loadingdone', remeasureText)
      clearTimeout(timer)
    }
  }, [])


  // WebSocket connection
  useEffect(() => {
    connectWebSocket()
    return () => {
      sceneGenerationRef.current += 1
      sceneLoadStatusRef.current = 'loading'
      const socket = websocketRef.current
      websocketRef.current = null
      socket?.close()
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current)
    }
  }, [])

  // Load existing elements when Excalidraw API becomes available
  useEffect(() => {
    if (excalidrawAPI) {
      // initial_elements may arrive before the API exists. HTTP is the fallback;
      // later WebSocket scenes invalidate this request through its generation.
      if (sceneLoadStatusRef.current !== 'ready') void loadExistingElements()
    }
  }, [excalidrawAPI])

  const loadExistingElements = async (): Promise<void> => {
    if (!excalidrawAPIRef.current) return
    const generation = pauseSceneSync()
    dropObsoleteSceneUpdates()
    try {
      const response = await fetch(`${canvasBase}/api/elements`, { signal: AbortSignal.timeout(10000) })
      const result: ApiResponse = await response.json()
      if (generation !== sceneGenerationRef.current) return
      if (!response.ok || !result.success || !Array.isArray(result.elements)) {
        throw new Error(result.error || 'Invalid scene response')
      }
      const filesResponse = await fetch(`${canvasBase}/api/files`, { signal: AbortSignal.timeout(10000) })
      const filesResult = await filesResponse.json() as ApiResponse
      if (generation !== sceneGenerationRef.current) return
      if (!filesResponse.ok || !filesResult.files) {
        throw new Error('Could not load scene files')
      }
      await preloadCanvasFonts()
      if (generation !== sceneGenerationRef.current) return
      ledgerRef.current.epoch = result.epoch
      applyServerScene(ledgerRef.current.wholeScene(result.elements as never), generation, filesResult.files)
      // The stored scene has the answer to a save whose own message the load replaced.
      flightRef.current?.done()
    } catch (error) {
      failSceneLoad(error, generation)
    }
  }

  const connectWebSocket = (): void => {
    // Guard CONNECTING too: the mount effect and the excalidrawAPI effect can
    // both run before the first socket opens, orphaning a live duplicate
    // connection whose handlers then process every broadcast twice.
    if (websocketRef.current &&
        (websocketRef.current.readyState === WebSocket.CONNECTING ||
         websocketRef.current.readyState === WebSocket.OPEN)) {
      return
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${protocol}//${window.location.host}${canvasBase}`

    const socket = new WebSocket(wsUrl)
    websocketRef.current = socket

    socket.onopen = () => {
      if (websocketRef.current !== socket) return
      setIsConnected(true)
      setSignedOut(false)
      everConnected.current = true
      void loadExistingElements()
      if (!readOnly) void loadComments()
    }

    socket.onmessage = (event: MessageEvent) => {
      if (websocketRef.current !== socket) return
      try {
        const data: WebSocketMessage = JSON.parse(event.data)
        void routeWebSocketMessage(data)
      } catch (error) {
        failSceneLoad(error)
      }
    }

    socket.onclose = (event: CloseEvent) => {
      if (websocketRef.current !== socket) return
      setIsConnected(false)
      pauseSceneSync()
      flightRef.current?.done()

      // The canvas is gone or cannot be loaded: reconnecting would only ask again.
      if (event.code === 4404 || event.code === 4410 || event.code === 1011) {
        setCanvasGone(true)
        return
      }

      // A socket cannot say why it was refused, and a host's ended session stops every save: ask over HTTP.
      // Not for a viewer, who has nothing to save: their 401 is a revoked link, not an ended session.
      if (!readOnly) void fetch(`${canvasBase}/api/mode`, { signal: AbortSignal.timeout(5000) })
        .then((response) => { if (websocketRef.current === socket) setSignedOut(response.status === 401) })
        .catch(() => {})

      // Reconnect after 3 seconds if not a clean close
      if (event.code !== 1000) {
        reconnectTimerRef.current = setTimeout(connectWebSocket, 3000)
      }
    }

    socket.onerror = (error: Event) => {
      if (websocketRef.current !== socket) return
      console.error('WebSocket error:', error)
      setIsConnected(false)
      pauseSceneSync()
    }
  }

  const canvasBusy = (): boolean => isCanvasBusy(excalidrawAPIRef.current?.getAppState())

  const dropObsoleteSceneUpdates = (): void => {
    deferredSceneMessagesRef.current = deferredSceneMessagesRef.current.filter(({ data }) => !SCENE_UPDATES.has(data.type))
  }

  const routeWebSocketMessage = async (data: WebSocketMessage): Promise<void> => {
    // A queue being replayed still counts as queued: its last message has left the array but is not applied yet.
    const queued = deferredSceneMessagesRef.current.length > 0 || flushingDeferredRef.current
    if (SERVER_SCENE_CHANGES.has(data.type)) setSceneRevision((n) => n + 1)
    if ((SCENE_UPDATES.has(data.type) && (queued || canvasBusy())) || (SCENE_REQUESTS.has(data.type) && queued)) {
      deferredSceneMessagesRef.current.push({ data, at: Date.now() })
      return
    }
    await handleWebSocketMessage(data)
  }

  const flushDeferredSceneMessages = async (): Promise<void> => {
    if (flushingDeferredRef.current) return
    flushingDeferredRef.current = true
    try {
      while (deferredSceneMessagesRef.current.length > 0 && !canvasBusy()) {
        const { data, at } = deferredSceneMessagesRef.current.shift()!
        if (SCENE_REQUESTS.has(data.type) && Date.now() - at > SCENE_REQUEST_MAX_HOLD_MS) continue
        await handleWebSocketMessage(data)
      }
    } finally {
      flushingDeferredRef.current = false
    }
  }

  const commentRequest = async (path: string, init?: RequestInit): Promise<{ comment?: CanvasComment } | null> => {
    try {
      const response = await fetch(`${canvasBase}/api/comments${path}`, { signal: AbortSignal.timeout(10000), ...init })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    } catch (error) {
      setCommentNotice(`Comment failed: ${(error as Error).message}`)
      return null
    }
  }

  const commentJson = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })

  const loadComments = async (): Promise<void> => {
    try {
      const response = await fetch(`${canvasBase}/api/comments`, { signal: AbortSignal.timeout(10000) })
      const data = await response.json()
      if (response.ok && Array.isArray(data.comments)) {
        setComments(data.comments as CanvasComment[])
      }
    } catch (error) {
      console.warn('Failed to load comments:', error)
    }
  }

  const saveComment = async (path: string, init: RequestInit): Promise<CanvasComment | null> => {
    const comment = (await commentRequest(path, init))?.comment ?? null
    if (comment) setComments((current) => upsertComment(current, comment))
    return comment
  }

  const createComment = async (text: string): Promise<void> => {
    if (!commentDraft) return
    const { point, anchorElementId } = commentDraft
    const comment = await saveComment('', commentJson('POST', { text, x: point.x, y: point.y, anchorElementId }))
    if (comment) setCommentDraft(null)
  }

  const replyToComment = (id: string, text: string): void => {
    void saveComment(`/${encodeURIComponent(id)}/messages`, commentJson('POST', { text }))
  }

  const setCommentStatus = (id: string, action: 'resolve' | 'reopen'): void => {
    void saveComment(`/${encodeURIComponent(id)}/${action}`, commentJson('POST', {}))
  }

  const deleteComment = (id: string): void => {
    void commentRequest(`/${encodeURIComponent(id)}`, { method: 'DELETE' }).then((done) => {
      if (!done) return
      setComments((current) => current.filter((c) => c.id !== id))
      setOpenCommentId((open) => (open === id ? null : open))
    })
  }

  const copyAgentPrompt = async (): Promise<void> => {
    const prompt = 'Resolve the open comments on my Excalidraw canvas: run `daigram comment list --open`, make each change it asks for, then run `daigram comment resolve <id> --note "<what you changed>"` for each one.'
    try {
      await navigator.clipboard.writeText(prompt)
      setCommentNotice('Copied. Paste it into your agent.')
    } catch {
      setCommentNotice('Could not copy to the clipboard.')
    }
  }

  // A screen position as a point of the scene; `box` is the canvas container's.
  const toScene = (clientX: number, clientY: number, box: DOMRect): Point => {
    const { zoom, scrollX, scrollY } = excalidrawAPIRef.current!.getAppState()
    return { x: (clientX - box.left) / zoom.value - scrollX, y: (clientY - box.top) / zoom.value - scrollY }
  }

  const startCommentDraft = (clientX: number, clientY: number, box: DOMRect): void => {
    const api = excalidrawAPIRef.current
    if (!api || readOnly) return
    const { zoom } = api.getAppState()
    const point = toScene(clientX, clientY, box)
    setOpenCommentId(null)
    setCommentDraft({ point, anchorElementId: elementAt(api.getSceneElements(), point, 8 / zoom.value) })
  }

  const focusComment = (id: string | null): void => {
    setOpenCommentId(id)
    const api = excalidrawAPIRef.current
    const comment = comments.find((c) => c.id === id)
    if (!api || !comment) return
    const anchor = api.getSceneElements().find((e) => e.id === comment.anchorElementId)
    const pin = pinPoint(comment, anchor)
    const { zoom, scrollX, scrollY, width, height } = api.getAppState()
    const x = (pin.x + scrollX) * zoom.value
    const y = (pin.y + scrollY) * zoom.value
    if (x < 0 || y < 0 || x > width || y > height) {
      api.updateScene({ appState: { scrollX: width / 2 / zoom.value - pin.x, scrollY: height / 2 / zoom.value - pin.y } })
    }
  }

  const sceneToLayer = (point: Point): Point => {
    const state = excalidrawAPI?.getAppState()
    return state ? { x: (point.x + state.scrollX) * state.zoom.value, y: (point.y + state.scrollY) * state.zoom.value } : point
  }

  // Set by a paste for the insert that follows it, which is the next onDuplicate.
  const pastedRef = useRef<readonly ExcalidrawElement[] | null>(null)
  const sceneElements = excalidrawAPI?.getSceneElements() ?? []
  const frames = listFrames(sceneElements)
  const viewState = excalidrawAPI?.getAppState()
  const actionTargetElement = sceneLoadStatus === 'ready' && viewState ? actionTarget(sceneElements, viewState.selectedElementIds) : undefined
  // An arrow, a line, a drawing or a frame has nothing the actions are for.
  const hasActions = (e: ExcalidrawElement): boolean => !['arrow', 'line', 'freedraw', 'frame'].includes(e.type)
  const single = actionTargetElement && hasActions(actionTargetElement) ? actionTargetElement : undefined
  // A table or a participant with evidence is a group: its card shows the link, and nothing that would add to it.
  const groupTarget = !single && sceneLoadStatus === 'ready' && viewState ? groupEvidenceTarget(sceneElements, viewState.selectedElementIds) : undefined
  const grouped = !single && sceneLoadStatus === 'ready' && viewState ? groupDescribable(sceneElements, viewState.selectedElementIds) : undefined
  const actionable = single ?? groupTarget ?? grouped
  const panelSlot = usePanelSlot(!!actionable)
  const activeFrame = viewState
    ? activeFrameId(frames, { x: -viewState.scrollX, y: -viewState.scrollY, width: viewState.width / viewState.zoom.value, height: viewState.height / viewState.zoom.value })
    : null
  const selectedForFrame = viewState
    ? sceneElements.filter((e) => viewState.selectedElementIds[e.id] && e.type !== 'frame' && !e.frameId)
    : []

  trackViewRef.current = comments.length > 0 || commentDraft !== null || frames.length > 0 || sceneElements.some((e) => evidenceOf(e) || descriptionOf(e))
  anchoredIdsRef.current = new Set(comments.flatMap((c) => (c.anchorElementId ? [c.anchorElementId] : [])))

  const updateFrames = (change: (all: readonly ExcalidrawElement[]) => ExcalidrawElement[]): void => {
    const api = excalidrawAPIRef.current
    if (!api) return
    userInteractedRef.current = true
    api.updateScene({ elements: change(api.getSceneElementsIncludingDeleted()), captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  }

  const numberFrames = (all: readonly ExcalidrawElement[], orderedIds: readonly string[]): ExcalidrawElement[] => {
    const position = new Map(orderedIds.map((id, index) => [id, index]))
    return all.map((e) => {
      const index = position.get(e.id)
      return index === undefined || e.customData?.frameOrder === index
        ? e
        : touch(e, { customData: { ...(e.customData ?? {}), frameOrder: index } } as Partial<ExcalidrawElement>)
    })
  }

  const reorderFrame = (id: string, targetId: string): void => {
    const ids = frames.map((p) => p.id)
    const from = ids.indexOf(id)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0 || from === to) return
    ids.splice(to, 0, ids.splice(from, 1)[0]!)
    updateFrames((all) => numberFrames(all, ids))
  }

  const goToFrame = (target: ExcalidrawElement): void => {
    excalidrawAPIRef.current?.scrollToContent(target, { fitToViewport: true, viewportZoomFactor: 0.92, animate: true, canvasOffsets: toolbarOffsets() })
  }

  // The views a link left are kept, so Back (or Alt+Left) returns to them one by one.
  const [trail, setTrail] = useState<View[]>([])
  const glideRef = useRef<(() => void) | null>(null)
  // Where a glide in progress is heading: a link followed meanwhile leaves that view, not the one passed on the way.
  const glideEndRef = useRef<View | null>(null)
  useEffect(() => () => glideRef.current?.(), [])
  const glideView = (api: ExcalidrawImperativeAPI, to: View): void => {
    glideRef.current?.()
    glideEndRef.current = to
    glideRef.current = glideTo(api, to, () => { glideEndRef.current = null })
  }
  const followLink = (link: string | null | undefined): boolean => {
    const api = excalidrawAPIRef.current
    const id = linkedId(link)
    const target = id === undefined ? undefined : api?.getSceneElements().find((e) => e.id === id && !e.isDeleted)
    if (!api || !target) return false
    const { scrollX, scrollY, zoom } = api.getAppState()
    const left = glideEndRef.current ?? { scrollX, scrollY, zoom: zoom.value }
    const end = viewAfter(api, () => api.scrollToContent(target, target.type === 'frame' ? { fitToViewport: true, viewportZoomFactor: 0.92, animate: false, canvasOffsets: toolbarOffsets() } : { fitToViewport: false, animate: false }))
    // In view mode Excalidraw opens the link again as the button comes up; a view left twice would make Back stay put.
    if (Math.abs(end.scrollX - left.scrollX) > 1 || Math.abs(end.scrollY - left.scrollY) > 1 || end.zoom !== left.zoom) setTrail((views) => [...views, left])
    glideView(api, end)
    return true
  }
  const goBack = (): void => {
    const view = trail[trail.length - 1]
    const api = excalidrawAPIRef.current
    if (!view || !api) return
    setTrail(trail.slice(0, -1))
    glideView(api, view)
  }

  // On the window, as a click that follows a link does not give the canvas the focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(event.target.tagName))
      // With something selected Alt+Arrow is Excalidraw's own move along a flowchart.
      const selecting = Object.keys(excalidrawAPIRef.current?.getAppState().selectedElementIds ?? {}).length > 0
      if (event.altKey && event.key === 'ArrowLeft' && trail.length > 0 && !typing && !selecting) {
        event.preventDefault()
        goBack()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [trail])

  const [locationHash, setLocationHash] = useState(() => window.location.hash)
  const openedHashRef = useRef('')
  useEffect(() => {
    const onHashChange = (): void => setLocationHash(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  // The scene loads after the page, so a link waits for its frame; `frames` is read, not a dependency.
  useEffect(() => {
    if (openedHashRef.current === locationHash) return
    const target = frameFromHash(frames, locationHash)
    const element = target && sceneElements.find((e) => e.id === target.id)
    if (!element) return
    openedHashRef.current = locationHash
    goToFrame(element)
  }, [locationHash, frames.length, excalidrawAPI])

  // replaceState fires no hashchange, so the state is set by hand; `self` because a new frame is not in `frames` yet.
  const selectFrame = (target: ExcalidrawElement): void => {
    goToFrame(target)
    if (!ownsHash(window.location.hash)) return
    const self = { id: target.id, name: (target as { name?: string | null }).name ?? '' }
    const hash = hashForFrame([...frames.filter((f) => f.id !== self.id), self], self)
    openedHashRef.current = hash
    setLocationHash(hash)
    window.history.replaceState(null, '', hash)
  }

  const newFrame = (name: string, box: { x: number; y: number; width: number; height: number }): ExcalidrawElement =>
    convertToExcalidrawElements([{ type: 'frame', children: [], name, ...box }] as Parameters<typeof convertToExcalidrawElements>[0])[0]!

  const addFrame = (): void => {
    const api = excalidrawAPIRef.current
    if (!api) return
    const frame = newFrame(uniqueFrameName(frames), nextFrameRect(frames, sceneElements))
    updateFrames((all) => numberFrames([...all, frame], [...frames.map((p) => p.id), frame.id]))
    selectFrame(frame)
    setRenamingFrameId(frame.id)
    // The name is typed in the list, so the list has to be showing.
    setCanvasPanelOpen(true)
  }

  const makeFrameFromSelection = (): void => {
    const api = excalidrawAPIRef.current
    if (!api || selectedForFrame.length === 0) return
    const members = new Set(selectedForFrame.map((e) => e.id))
    for (const e of selectedForFrame) for (const b of e.boundElements ?? []) if (b.type === 'text') members.add(b.id)
    const inside = sceneElements.filter((e) => members.has(e.id))
    const pad = 48
    const x = Math.min(...inside.map((e) => e.x)) - pad
    const y = Math.min(...inside.map((e) => e.y)) - pad
    const frame = newFrame(uniqueFrameName(frames), {
      x, y,
      width: Math.max(...inside.map((e) => e.x + e.width)) + pad - x,
      height: Math.max(...inside.map((e) => e.y + e.height)) + pad - y
    })
    updateFrames((all) => {
      const first = all.findIndex((e) => members.has(e.id))
      const framed = all.map((e) => (members.has(e.id) ? touch(e, { frameId: frame.id }) : e))
      framed.splice(first, 0, frame)
      return numberFrames(framed, [...frames.map((p) => p.id), frame.id])
    })
    selectFrame(frame)
    setRenamingFrameId(frame.id)
    setCanvasPanelOpen(true)
  }

  const renameFrame = (id: string, name: string): void => {
    setRenamingFrameId(null)
    const trimmed = name.trim()
    const current = frames.find((f) => f.id === id)
    if (trimmed && current && trimmed !== current.name) {
      const unique = uniqueFrameName(frames, trimmed, id)
      updateFrames((all) => all.map((e) => (e.id === id ? touch(e, { name: unique } as Partial<ExcalidrawElement>) : e)))
    }
  }

  const fitFrame = (id: string): void => {
    const children = sceneElements.filter((e) => e.frameId === id)
    if (children.length === 0) return
    const pad = 48
    const x = Math.min(...children.map((e) => e.x)) - pad
    const y = Math.min(...children.map((e) => e.y)) - pad
    const box = {
      x, y,
      width: Math.max(...children.map((e) => e.x + e.width)) + pad - x,
      height: Math.max(...children.map((e) => e.y + e.height)) + pad - y
    }
    updateFrames((all) => all.map((e) => (e.id === id ? touch(e, box) : e)))
  }

  // A frame goes with what is on it, as from the frame list; `also` are other selected shapes that go with it. Asks first only if it holds shapes.
  const deleteFrames = (ids: readonly string[], also: Readonly<Record<string, unknown>> = {}): void => {
    const doomed = new Set(ids)
    const named = frames.filter((f) => doomed.has(f.id))
    const count = sceneElements.filter((e) => e.frameId && doomed.has(e.frameId)).length
    const what = named.length === 1 ? `"${named[0]!.name}"` : `${named.length} frames`
    if (count > 0 && !window.confirm(`Delete ${what} and its ${count} shape${count === 1 ? '' : 's'}?`)) return
    updateFrames((all) => {
      const goes = new Set(all.filter((e) => doomed.has(e.id) || also[e.id] || (e.frameId && doomed.has(e.frameId))).map((e) => e.id))
      // The label of a shape that goes is not selected with it, nor on the frame.
      return all.map((e) => (goes.has(e.id) || (e.type === 'text' && e.containerId && goes.has(e.containerId)) ? touch(e, { isDeleted: true } as Partial<ExcalidrawElement>) : e))
    })
  }

  // Excalidraw's own delete (the key, or the trash button of the left panel) removes only the frame and leaves its shapes behind.
  const deleteSelectedFrames = (): boolean => {
    if (locked || sceneLoadStatus !== 'ready') return false
    const selected = excalidrawAPIRef.current?.getAppState().selectedElementIds ?? {}
    const ids = frames.filter((f) => selected[f.id]).map((f) => f.id)
    if (ids.length === 0) return false
    deleteFrames(ids, selected)
    return true
  }
  const deleteSelectedFramesRef = useRef(deleteSelectedFrames)
  deleteSelectedFramesRef.current = deleteSelectedFrames
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(event.target.tagName))
      if ((event.key === 'Delete' || event.key === 'Backspace') && !typing && deleteSelectedFramesRef.current()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const openComments = comments.filter((c) => c.status === 'open').length
  const toggleComments = (): void => { setCommentsPanelOpen((open) => !open); setAiOpen(false) }
  const toggleAi = (): void => { setAiOpen((open) => !open); setCommentsPanelOpen(false) }
  // The chat does the work, so the comment buttons only open it with the request; it uses the model chosen there.
  const askAi = (commentId: string | null): void => {
    const text = commentId
      ? `Deal with comment ${commentId}: read it with list_comments, then make the change it asks for or answer it with reply_to_comment, and resolve it with resolve_comments and a note of what you did.`
      : 'Deal with the open comments on this canvas: read them with list_comments, make each change a comment asks for or answer it with reply_to_comment, and resolve each one you have dealt with, with a note of what you did.'
    setAiRequest((last) => ({ id: (last?.id ?? 0) + 1, text }))
    setCommentsPanelOpen(false)
    setAiOpen(true)
  }

  const toggleCanvasPanel = (): void => {
    // A name being typed in the list goes with the list.
    setRenamingFrameId(null)
    setCanvasPanelOpen((open) => {
      // The remembered state is the wide screen's: a panel opened briefly on a phone must not reopen on a desktop.
      if (!compact) try { window.localStorage.setItem('daigram-canvas-panel', open ? 'closed' : 'open') } catch { /* per-viewer convenience only */ }
      return !open
    })
  }

  const toggleDim = (): void => {
    setDimFrames((on) => {
      try { window.localStorage.setItem('daigram-dim-frames', on ? 'off' : 'on') } catch { /* per-viewer convenience only */ }
      return !on
    })
  }

  const toggleRightClick = (): void => {
    setRightClickComments((on) => {
      try { window.localStorage.setItem('daigram-right-click', on ? 'menu' : 'comment') } catch { /* per-viewer convenience only */ }
      return !on
    })
  }

  const openCommentsByFrame = new Map(frames.map((p) => [p.id, comments.filter((c) => {
    if (c.status !== 'open') return false
    const anchor = sceneElements.find((e) => e.id === c.anchorElementId)
    const at = pinPoint(c, anchor)
    return at.x >= p.x && at.x <= p.x + p.width && at.y >= p.y && at.y <= p.y + p.height
  }).length]))

  useEffect(() => {
    if (!commentNotice) return
    const timer = setTimeout(() => setCommentNotice(null), 4000)
    return () => clearTimeout(timer)
  }, [commentNotice])

  const handleWebSocketMessage = async (data: WebSocketMessage): Promise<void> => {
    if (data.type === 'comment_updated') {
      const comment = (data as any).comment as CanvasComment | undefined
      if (comment?.id) setComments((current) => upsertComment(current, comment))
      return
    }
    if (data.type === 'comment_deleted') {
      const id = (data as any).id as string
      setComments((current) => current.filter((c) => c.id !== id))
      setOpenCommentId((open) => (open === id ? null : open))
      return
    }

    const excalidrawAPI = excalidrawAPIRef.current
    if (!excalidrawAPI) {
      return
    }

    if (SCENE_MUTATIONS.has(data.type) && sceneLoadStatusRef.current !== 'ready') {
      // An incremental event cannot prove that a failed or pending full load
      // was complete. Fetch the current full scene instead of reopening sync.
      void loadExistingElements()
      return
    }

    try {
      // What changed, merged into the page's scene. An update can resize a shape, so its label is wrapped again.
      const mergeChange = (remote: Remote, own = false): void =>
        applyServerScene(remote, pauseSceneSync(), undefined, { refreshDimensions: true, own })
      const upsert = (elements: ServerElement[]): void => {
        if (elements.length > 0) mergeChange({ elements: elements as never, deletedIds: [] })
      }

      switch (data.type) {
        case 'initial_elements':
          {
            // Re-sent before a browser export. Applying it would cut off a shape being drawn, and this tab has the news anyway.
            if ((data as any).forExport && sceneLoadStatusRef.current === 'ready' &&
                (canvasBusy() || deferredSceneMessagesRef.current.length > 0 || flushingDeferredRef.current)) break
            const generation = pauseSceneSync()
            dropObsoleteSceneUpdates()
            if (!Array.isArray(data.elements)) throw new Error('Invalid initial scene')
            // Measure the first scene with the real fonts, not a fallback
            await preloadCanvasFonts()
            if (generation !== sceneGenerationRef.current) return
            ledgerRef.current.epoch = data.epoch
            applyServerScene(ledgerRef.current.wholeScene(data.elements as never), generation, (data as any).files)
            flightRef.current?.done()
          }
          break

        case 'files_added':
          if (Array.isArray((data as any).files)) {
            excalidrawAPI.addFiles((data as any).files)
            rememberServerFiles((data as any).files)
          }
          break

        case 'file_deleted':
          // Upload it again if an image on the canvas still uses it
          if (typeof (data as any).fileId === 'string') {
            serverFileIdsRef.current.delete((data as any).fileId)
          }
          break

        case 'element_created':
          if (!data.element) throw new Error('Missing created element')
          upsert([data.element])
          break

        case 'element_updated':
          if (!data.element) throw new Error('Missing updated element')
          upsert([data.element])
          break

        case 'element_deleted':
          if (!data.elementId) throw new Error('Missing deleted element ID')
          mergeChange({ elements: [], deletedIds: [data.elementId] })
          break

        case 'elements_batch_created':
          if (!Array.isArray(data.elements)) throw new Error('Invalid element batch')
          upsert(data.elements)
          break

        case 'elements_synced': {
          if (!Array.isArray(data.elements) || !Array.isArray(data.deletedIds)) throw new Error('Invalid synced changes')
          ledgerRef.current.epoch = data.epoch
          const flight = flightRef.current
          const own = !!flight && data.from === flight.from
          if (own) ledgerRef.current.acknowledge(flight!.sent)
          try {
            mergeChange({ elements: data.elements as never, deletedIds: data.deletedIds, order: data.order }, own)
          } finally {
            if (own) flight!.done()
          }
          break
        }

        case 'sync_status':
          console.log(`Server sync status: ${data.count} elements`)
          break

        case 'select_elements':
          if (data.ids) excalidrawAPIRef.current?.updateScene({ appState: { selectedElementIds: Object.fromEntries(data.ids.map((id) => [id, true as const])) } })
          break

        case 'canvas_cleared':
          console.log('Canvas cleared by server')
          ledgerRef.current.reset()
          ledgerRef.current.epoch = data.epoch
          if (flightRef.current) flightRef.current.sent = { upserts: new Map(), deletes: new Set(), order: [] }
          applySceneUpdateWithoutAutoSync(excalidrawAPI, { elements: [], captureUpdate: CaptureUpdateAction.NEVER })
          applyServerScene({ elements: [], deletedIds: [] }, pauseSceneSync())
          break

        case 'export_image_request':
          if (data.requestId) {
            try {
              if (!canSyncScene()) throw new Error('Scene is not fully loaded; export is paused')
              // Same option surface as the headless renderer (renderer:'node'),
              // so `--renderer browser` accepts identical flags.
              const opts = data.options ?? {}
              const embedScene = opts.embedScene === true
              if (embedScene && data.format !== 'png') throw new Error('embedScene is only supported for PNG exports')
              const allElements = excalidrawAPI.getSceneElements()
              const wanted = opts.elementIds ? new Set(opts.elementIds) : null
              const elements = wanted
                ? allElements.filter(el => wanted.has(el.id) || (el.type === 'text' && (el as any).containerId && wanted.has((el as any).containerId)))
                : allElements
              const exportingFrame = opts.frameId
                ? (allElements.find(el => el.id === opts.frameId && (el.type === 'frame' || el.type === 'magicframe')) as any) ?? null
                : null
              if (opts.frameId && !exportingFrame) throw new Error(`Unknown frame id: ${opts.frameId}`)
              let exportElements = embedScene && exportingFrame
                ? elementsOverlappingBBox({ elements, bounds: exportingFrame, type: 'overlap' })
                  .filter((el: ExcalidrawElement) => !el.frameId || el.frameId === exportingFrame.id)
                : elements
              if (embedScene) {
                const exportedIds = new Set(exportElements.map((el: ExcalidrawElement) => el.id))
                exportElements = exportElements.map((el: ExcalidrawElement) =>
                  el.frameId && !exportedIds.has(el.frameId) ? { ...el, frameId: null } : el)
              }
              const appState = excalidrawAPI.getAppState()
              const exportScale = opts.scale ?? 1
              const exportAppState = {
                ...appState,
                exportBackground: data.background !== false,
                exportEmbedScene: embedScene,
                ...(opts.dark !== undefined ? { exportWithDarkMode: opts.dark } : {}),
                exportScale
              }
              const files = excalidrawAPI.getFiles()

              if (data.format === 'svg') {
                const svg = await exportToSvg({
                  elements,
                  appState: exportAppState,
                  files,
                  exportPadding: opts.padding,
                  exportingFrame
                })
                const serialized = new XMLSerializer().serializeToString(svg)
                const svgString = opts.watermark ? watermarkSvg(serialized, opts.watermark) : serialized
                await fetch(`${canvasBase}/api/export/image/result`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    requestId: data.requestId,
                    format: 'svg',
                    data: svgString
                  })
                })
              } else {
                let drawnScale = exportScale
                const drawn = await exportToBlob({
                  elements: exportElements,
                  appState: exportAppState,
                  files,
                  mimeType: 'image/png',
                  // exportToCanvas takes the scale from here, not from appState.exportScale.
                  getDimensions: (width: number, height: number) => {
                    const whole = opts.watermark ? watermarkBox(width, height, opts.watermark) : { width, height }
                    const scale = Math.min(exportScale, (opts.maxDimension ?? Infinity) / Math.max(whole.width, whole.height))
                    drawnScale = scale
                    return { width: width * scale, height: height * scale, scale }
                  },
                  exportPadding: opts.padding,
                  exportingFrame
                })
                const blob = opts.watermark
                  ? await watermarkPng(drawn, opts.watermark, {
                    scale: drawnScale,
                    background: data.background !== false ? appState.viewBackgroundColor : null,
                    dark: exportAppState.exportWithDarkMode
                  })
                  : drawn
                const reader = new FileReader()
                reader.onload = async () => {
                  try {
                    const resultString = reader.result as string
                    const base64 = resultString?.split(',')[1]
                    if (!base64) {
                      throw new Error('Could not extract base64 data from result')
                    }
                    await fetch(`${canvasBase}/api/export/image/result`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        requestId: data.requestId,
                        format: 'png',
                        data: base64
                      })
                    })
                  } catch (readerError) {
                    console.error('Image export (FileReader) failed:', readerError)
                    await fetch(`${canvasBase}/api/export/image/result`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        requestId: data.requestId,
                        error: (readerError as Error).message
                      })
                    }).catch(() => { })
                  }
                }
                reader.onerror = async () => {
                  console.error('FileReader error:', reader.error)
                  await fetch(`${canvasBase}/api/export/image/result`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      requestId: data.requestId,
                      error: reader.error?.message || 'FileReader failed'
                    })
                  }).catch(() => { })
                }
                reader.readAsDataURL(blob)
              }
            } catch (exportError) {
              console.error('Image export failed:', exportError)
              await fetch(`${canvasBase}/api/export/image/result`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  requestId: data.requestId,
                  error: (exportError as Error).message
                })
              })
            }
          }
          break

        case 'set_viewport':
          console.log('Received viewport control request', data)
          if (data.requestId) {
            try {
              if (data.scrollToContent) {
                const allElements = excalidrawAPI.getSceneElements()
                if (allElements.length > 0) {
                  excalidrawAPI.scrollToContent(allElements, {
                    fitToViewport: true,
                    viewportZoomFactor: data.viewportZoomFactor,
                    animate: true,
                    canvasOffsets: toolbarOffsets()
                  })
                }
              } else if (data.scrollToElementIds !== undefined) {
                if (!Array.isArray(data.scrollToElementIds) ||
                    data.scrollToElementIds.length === 0 ||
                    !data.scrollToElementIds.every(id => typeof id === 'string' && id.length > 0)) {
                  throw new Error('scrollToElementIds must be a non-empty array of element IDs')
                }
                const allElements = excalidrawAPI.getSceneElements()
                const requestedIds = new Set(data.scrollToElementIds)
                const targetElements = allElements.filter(el => requestedIds.has(el.id))
                const foundIds = new Set(targetElements.map(el => el.id))
                const missingIds = data.scrollToElementIds.filter(id => !foundIds.has(id))
                if (missingIds.length > 0) {
                  throw new Error(`Elements not found for IDs: ${missingIds.join(', ')}`)
                }
                excalidrawAPI.scrollToContent(targetElements, {
                  fitToViewport: true,
                  viewportZoomFactor: data.viewportZoomFactor,
                  animate: true,
                  canvasOffsets: toolbarOffsets()
                })
              } else if (data.scrollToElementId) {
                const allElements = excalidrawAPI.getSceneElements()
                const targetElement = allElements.find(el => el.id === data.scrollToElementId)
                if (targetElement) {
                  excalidrawAPI.scrollToContent([targetElement], { fitToViewport: false, animate: true })
                } else {
                  throw new Error(`Element ${data.scrollToElementId} not found`)
                }
              } else {
                // Direct zoom/scroll control
                const appState: any = {}
                if (data.zoom !== undefined) {
                  appState.zoom = { value: data.zoom }
                }
                if (data.offsetX !== undefined) {
                  appState.scrollX = data.offsetX
                }
                if (data.offsetY !== undefined) {
                  appState.scrollY = data.offsetY
                }
                if (Object.keys(appState).length > 0) {
                  applySceneUpdateWithoutAutoSync(excalidrawAPI, { appState })
                }
              }

              await fetch(`${canvasBase}/api/viewport/result`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  requestId: data.requestId,
                  success: true,
                  message: 'Viewport updated'
                })
              })
            } catch (viewportError) {
              console.error('Viewport control failed:', viewportError)
              await fetch(`${canvasBase}/api/viewport/result`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  requestId: data.requestId,
                  error: (viewportError as Error).message
                })
              }).catch(() => { })
            }
          }
          break

        default:
          console.log('Unknown WebSocket message type:', data.type)
      }
      if (readOnly && SCENE_MUTATIONS.has(data.type)) void fetchMissingFiles(excalidrawAPI)
    } catch (error) {
      console.error('Error processing WebSocket message:', error, data)
      if (data.type === 'initial_elements' || data.type === 'canvas_cleared' || SCENE_MUTATIONS.has(data.type)) {
        failSceneLoad(error)
      }
    }
  }

  // A viewer is sent only the pictures on the canvas, so an element can bring back a stored one this page never had.
  const fetchMissingFiles = async (api: ExcalidrawImperativeAPI): Promise<void> => {
    const held = api.getFiles()
    if (!api.getSceneElements().some((e) => e.type === 'image' && e.fileId && !held[e.fileId])) return
    try {
      const response = await fetch(`${canvasBase}/api/files`, { signal: AbortSignal.timeout(10000) })
      const { files } = await response.json() as ApiResponse
      if (files) api.addFiles(Object.values(files) as Parameters<typeof api.addFiles>[0])
    } catch (error) {
      console.warn('Could not fetch the pictures:', error)
    }
  }

  // Format sync time display
  const formatSyncTime = (time: Date | null): string => {
    if (!time) return ''
    return time.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  }

  // Main sync function
  const syncToBackend = async (options: { silent?: boolean } = {}): Promise<void> => {
    const { silent = false } = options
    // Every caller, including manual sync and Mermaid, must respect a failed
    // restore. A user interaction alone is not evidence of a complete scene.
    if (!canSyncScene()) return

    // Read through the ref: WS message handlers attached at mount capture a
    // stale closure where the excalidrawAPI state is still null.
    const api = excalidrawAPIRef.current
    if (!api) {
      console.warn('Excalidraw API not available')
      return
    }

    if (syncInFlightRef.current) {
      return
    }

    if (autoSyncTimerRef.current) {
      clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = null
    }

    syncInFlightRef.current = true
    let saved = false
    if (!silent) {
      setSyncStatus('syncing')
    }

    try {
      // 1. What changed since the server last agreed. A save asked for by hand is sent even when nothing did.
      const activeElements = api.getSceneElements()
      const changes = ledgerRef.current.changes(activeElements as never, !silent)
      if (!changes) return
      console.log(`Syncing ${changes.upserts.length} changed and ${changes.deletes.length} deleted elements to backend`)

      // 2. Upload image files the server lacks, before the elements that use
      // them. An image element only holds a fileId; without the file the
      // server keeps a dangling reference and a reload shows a broken image.
      // One request per file keeps each body under the server's JSON limit.
      const usedFileIds = new Set(activeElements.flatMap(el =>
        el.type === 'image' && el.fileId ? [el.fileId as string] : []))
      const newFiles = Object.values(api.getFiles()).filter(file =>
        usedFileIds.has(file.id) && file.dataURL && !serverFileIdsRef.current.has(file.id))
      for (const file of newFiles) {
        const fileResponse = await fetch(`${canvasBase}/api/files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: [{
            id: file.id, dataURL: file.dataURL, mimeType: file.mimeType, created: file.created
          }] })
        })
        if (fileResponse.status === 401) setSignedOut(true)
        if (!fileResponse.ok) throw new Error(`Image upload failed: HTTP ${fileResponse.status}`)
        serverFileIdsRef.current.add(file.id)
      }

      // 3. Send to backend
      const from = `${tabIdRef.current}:${++saveCountRef.current}`
      let done = (): void => {}
      const merged = new Promise<void>((resolve) => { done = resolve })
      flightRef.current = { from, done, sent: ledgerRef.current.sending(changes, activeElements as never) }
      const response = await fetch(`${canvasBase}/api/elements/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          changes,
          from,
          timestamp: new Date().toISOString()
        })
      })

      setSignedOut(response.status === 401)

      if (response.ok) {
        const result: ApiResponse = await response.json()
        // Until its message is merged, a second save would be made on a stale view of the server.
        await Promise.race([merged, new Promise((resolve) => setTimeout(resolve, 30_000))])
        saved = true
        setLastSyncTime(new Date())
        console.log(`Sync successful: ${result.count} elements synced`)

        if (silent) {
          setSyncStatus((status) => (status === 'error' ? 'idle' : status))
        } else {
          setSyncStatus('success')
          // Reset status after 2 seconds
          setTimeout(() => setSyncStatus((status) => (status === 'success' ? 'idle' : status)), 2000)
        }
      } else if (response.status === 409) {
        // Cleared or replaced meanwhile: not a failure. What is still unsaved once the news is merged is sent again.
        saved = true
        setSyncStatus('idle')
      } else {
        const error: ApiResponse = await response.json()
        console.error('Sync failed:', error.error)
        // Also after an auto-save: it is the only sign that an edit is not on the server.
        setSyncStatus('error')
      }
    } catch (error) {
      console.error('Sync error:', error)
      setSyncStatus('error')
    } finally {
      flightRef.current = null
      syncInFlightRef.current = false
      // Edits made while it was on its way. A failed save waits for the next change instead of repeating itself.
      if (saved) setTimeout(() => scheduleAutoSyncRef.current(), 0)
    }
  }

  const scheduleAutoSync = (): void => {
    if (!canSyncScene() || !excalidrawAPI) {
      return
    }
    if (!userInteractedRef.current) {
      return
    }
    if (suppressAutoSyncCountRef.current > 0 || canvasBusy()) {
      return
    }
    if (!hasUnsaved(excalidrawAPI)) {
      return
    }
    if (autoSyncTimerRef.current) {
      clearTimeout(autoSyncTimerRef.current)
    }

    autoSyncTimerRef.current = setTimeout(() => {
      autoSyncTimerRef.current = null
      if (suppressAutoSyncCountRef.current > 0 || syncInFlightRef.current || canvasBusy()) {
        return
      }
      void syncToBackend({ silent: true })
    }, AUTO_SYNC_DEBOUNCE_MS)
  }
  scheduleAutoSyncRef.current = scheduleAutoSync

  // Saves what auto-sync has not sent yet. A page nobody has touched must not write what it merely tidied on load.
  const saveNow = async (): Promise<void> => {
    if (!userInteractedRef.current) return
    if (autoSyncTimerRef.current) {
      clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = null
    }
    for (let waited = 0; syncInFlightRef.current && waited < 5000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
    const api = excalidrawAPIRef.current
    if (api && hasUnsaved(api)) await syncToBackend({ silent: true })
  }

  // While a line is being drawn, agent changes are held back, and a save would wait for its own held-back answer.
  const saveForExport = async (): Promise<void> => {
    if (canvasBusy() || deferredSceneMessagesRef.current.length > 0 || flushingDeferredRef.current) return
    await saveNow()
  }

  // An edit not yet saved would be dropped with this instance. A later click, or leaving by Back, cancels this one.
  const switchToken = useRef(0)
  useEffect(() => () => { switchToken.current += 1 }, [])
  const switchCanvas = async (id: string, frameId?: string): Promise<void> => {
    const token = ++switchToken.current
    await saveNow()
    if (token === switchToken.current) onSwitch(id, frameId)
  }

  const clearCanvas = async (): Promise<void> => {
    if (!canSyncScene()) return
    if (!window.confirm('Clear the whole canvas? The last three cleared scenes are kept as snapshots.')) return
    const generation = pauseSceneSync()
    try {
      const response = await fetch(`${canvasBase}/api/elements/clear`, {
        method: 'DELETE', signal: AbortSignal.timeout(10000)
      })
      if (!response.ok) throw new Error('Could not clear the saved canvas')
      // The server broadcasts canvas_cleared. HTTP is a fallback when that
      // message has not arrived; do not overwrite a newer WebSocket scene.
      if (generation === sceneGenerationRef.current) await loadExistingElements()
    } catch (error) {
      failSceneLoad(error, generation)
    }
  }

  const openFileRef = useRef<HTMLInputElement | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const sceneReady = !!excalidrawAPI && isConnected && sceneLoadStatus === 'ready'
  // Excalidraw owns the theme: onChange copies it back to the prop and storage. Setting the prop here would be undone by that.
  const toggleTheme = (): void => {
    excalidrawAPI?.updateScene({ appState: { theme: theme === 'dark' ? 'light' : 'dark' } })
  }
  const toggleSnap = (mode: Exclude<Snap, 'off'>): void => {
    snapAsked()
    excalidrawAPI?.updateScene({ appState: snapState(snap === mode ? 'off' : mode) })
  }
  const fileItems: MenuItem[] = [
    ...(readOnly ? [] : [{ label: 'Open file…', run: () => openFileRef.current?.click(), disabled: !sceneReady || locked }]),
    { label: 'Save to file', run: () => excalidrawAPI && saveSceneFile(excalidrawAPI, canvasId), disabled: !sceneReady },
    { label: 'Export & share…', run: () => setExportOpen(true), disabled: !sceneReady },
    { label: 'Find on canvas', run: () => excalidrawAPI && showSearch(excalidrawAPI), disabled: !sceneReady },
    { label: 'Help', run: () => excalidrawAPI && showHelp(excalidrawAPI), disabled: !sceneReady },
    ...(readOnly ? [] : [{ label: 'Clear canvas', run: () => void clearCanvas(), disabled: !sceneReady || locked }])
  ]
  const settingsItems: MenuItem[] = [
    { label: 'Focus on the current frame', run: toggleDim, checked: dimFrames, disabled: frames.length === 0 },
    ...(readOnly ? [] : [
      { label: 'Snap to objects', run: () => toggleSnap('objects'), checked: snap === 'objects', disabled: !excalidrawAPI },
      { label: 'Snap to grid', run: () => toggleSnap('grid'), checked: snap === 'grid', disabled: !excalidrawAPI }
    ]),
    ...(readOnly || !hasMouse ? [] : [{ label: 'Right-click to comment', run: toggleRightClick, checked: rightClickComments }]),
    { label: theme === 'dark' ? 'Light mode' : 'Dark mode', run: toggleTheme }
  ]
  // With the socket refused too, the session is over: nothing of the canvas stays on show for whoever sits down next.
  const lockedOut = signedOut && !isConnected && !readOnly
  useEffect(() => {
    // A reload drops the canvas from memory too. Not with unsaved changes or a draft, which it would lose, and only
    // once, not in a loop.
    const api = excalidrawAPIRef.current
    const drafting = [...document.querySelectorAll<HTMLTextAreaElement>('.app textarea, .app input:not([type])')].some((field) => field.value.trim())
    if (lockedOut && everConnected.current && api && !drafting && !hasUnsaved(api)) window.location.reload()
  }, [lockedOut])

  const listed = (list: CanvasInfo[]): void => setCanvasName(list.find((canvas) => canvas.id === canvasId)?.name ?? '')
  useEffect(() => { if (!readOnly) listCanvases().then(listed).catch(() => {}) }, [])
  useEffect(() => {
    const app = host?.name ?? 'daigram'
    document.title = canvasName && !lockedOut ? `${canvasName} · ${app}` : app
  }, [canvasName, host, lockedOut])

  const navLinks = host?.links ?? []
  const fileLinks = navLinks.filter((link) => link.group === 'file')
  const headerLinks = navLinks.filter((link) => !link.group)
  const exportPanels = navLinks.filter((link) => link.group === 'export')
  const onFileChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!window.confirm(`Replace this canvas with ${file.name}?`)) return
    openSceneFile(file, canvasBase).catch((error: Error) => window.alert(error.message))
  }

  return (
    <div className="app" data-theme={theme}>
      <input ref={openFileRef} type="file" accept=".excalidraw,.json,.png" hidden onChange={onFileChosen} />
      {exportOpen && (
        <ExportDialog
          canvasId={canvasId}
          canvasName={canvasName}
          base={canvasBase}
          frames={frames.map((f) => ({ id: f.id, name: f.name }))}
          // A line still being drawn is not on the server, which draws the pictures.
          selectedIds={Object.keys(viewState?.selectedElementIds ?? {}).filter((id) => viewState?.selectedElementIds[id] && id !== excalidrawAPI?.getAppState().multiElement?.id)}
          activeFrame={activeFrame}
          dark={theme === 'dark'}
          panels={exportPanels}
          revision={sceneRevision}
          save={saveForExport}
          onClose={() => setExportOpen(false)}
        />
      )}
      {feedbackOpen && <FeedbackDialog base={canvasBase} onClose={() => setFeedbackOpen(false)} />}
      {compact ? (
        <CompactBar
          panelOpen={canvasPanelOpen}
          connected={isConnected}
          readOnly={readOnly}
          locked={locked}
          openComments={openComments}
          commentsOpen={commentsPanelOpen}
          aiOpen={aiOpen}
          syncing={syncStatus === 'syncing'}
          canSync={syncStatus !== 'syncing' && sceneReady}
          syncFailed={syncStatus === 'error'}
          menuItems={[...fileItems, ...settingsItems, ...(readOnly ? [] : [{ label: 'Feedback…', run: () => setFeedbackOpen(true) }])]}
          navLinks={[...fileLinks, ...headerLinks]}
          onPanel={toggleCanvasPanel}
          onLock={() => onLockedChange(!locked)}
          onComments={toggleComments}
          onAi={toggleAi}
          onSync={() => void syncToBackend()}
        />
      ) : (
        <div className="header">
          <div className="header-left">
            <button
              className={canvasPanelOpen ? 'btn-primary' : 'btn-secondary'}
              onClick={toggleCanvasPanel}
              aria-pressed={canvasPanelOpen}
            >
              Canvases
            </button>
            <HeaderMenu label="File" items={fileItems} links={fileLinks} />
            <HeaderMenu label="Settings" items={settingsItems} links={[]} />
            {!readOnly && <button className="btn-secondary" onClick={() => setFeedbackOpen(true)}>Feedback</button>}
            <h1>{host && (host.name ?? 'daigram')}</h1>
            {headerLinks.length > 0 && (
              <nav className="nav-links" aria-label="Site">
                {headerLinks.map((link) => <a key={link.href} href={link.href}>{link.label}</a>)}
              </nav>
            )}
          </div>
          <div className="controls">
            {readOnly && <span className="view-only">View only</span>}
            <div className="status">
              <div className={`status-dot ${isConnected ? 'status-connected' : 'status-disconnected'}`}></div>
              <span>{isConnected ? 'Connected' : 'Disconnected'}</span>
            </div>

            {!readOnly && (<>
            {/* Sync Controls */}
            <div className="sync-controls">
              <button
                className={`btn-primary ${syncStatus === 'syncing' ? 'btn-loading' : ''}`}
                onClick={() => void syncToBackend()}
                disabled={syncStatus === 'syncing' || !excalidrawAPI || !isConnected || sceneLoadStatus !== 'ready'}
              >
                {syncStatus === 'syncing' && <span className="spinner"></span>}
                {syncStatus === 'syncing' ? 'Saving...' : 'Save now'}
              </button>

              {/* Sync Status */}
              <div className="sync-status">
                {syncStatus === 'success' && (
                  <span className="sync-success">✅ Saved</span>
                )}
                {syncStatus === 'error' && (
                  <span className="sync-error">❌ Not saved</span>
                )}
                {lastSyncTime && syncStatus === 'idle' && (
                  <span className="sync-time">
                    Saved {formatSyncTime(lastSyncTime)}
                  </span>
                )}
              </div>
            </div>

            {(touchDevice || locked) && (
              <button className={locked ? 'btn-secondary' : 'btn-primary'} onClick={() => onLockedChange(!locked)} aria-pressed={!locked}>{locked ? 'Edit' : 'Done'}</button>
            )}

            <button
              className={commentsPanelOpen ? 'btn-primary' : 'btn-secondary'}
              onClick={toggleComments}
              aria-pressed={commentsPanelOpen}
            >
              Comments ({openComments})
            </button>

            <button
              className={aiOpen ? 'btn-primary' : 'btn-secondary'}
              onClick={toggleAi}
              aria-pressed={aiOpen}
            >
              Chat
            </button>
            </>)}

          </div>
        </div>
      )}

      {canvasGone && (
        <div className="scene-load-status" role="alert">
          <span>This canvas no longer exists.</span>
          <a className="btn-secondary" href="/">Open the main canvas</a>
        </div>
      )}

      {sceneLoadStatus === 'loading' && (
        <div role="status">
          <div className="load-bar" aria-hidden="true" />
          <span className="sr-only">Loading canvas. Sync is paused until the scene is ready.</span>
        </div>
      )}

      {sceneLoadStatus === 'failed' && (
        <div className="scene-load-status" role="alert">
          <span>Canvas could not be loaded. Sync is paused to protect your saved scene.</span>
          <button className="btn-secondary" onClick={() => void loadExistingElements()}>Retry loading</button>
        </div>
      )}

      {signedOut && (
        <div className={`scene-load-status${lockedOut ? ' locked-out' : ''}`} role="alert">
          <span>You are signed out. Changes made here are not saved until you sign in again.</span>
          {host?.signIn
            ? <a className="btn-secondary" href={host.signIn} target="_blank" rel="noopener">Sign in</a>
            : <button className="btn-secondary" onClick={() => window.location.reload()}>Reload</button>}
        </div>
      )}

      {/* Canvas Container */}
      <div className="canvas-container">
        {compact && canvasPanelOpen && <div className="panel-backdrop" onClick={toggleCanvasPanel} />}
        {canvasPanelOpen && (
          <CanvasPanel
            currentId={canvasId}
            readOnly={readOnly}
            onHide={toggleCanvasPanel}
            onList={listed}
            onSwitch={(id, frameId) => void switchCanvas(id, frameId)}
            frames={{
              frames,
              activeId: activeFrame,
              openComments: openCommentsByFrame,
              renamingId: renamingFrameId,
              onSelect: (id) => { const target = sceneElements.find((e) => e.id === id); if (target) selectFrame(target) },
              onReorder: reorderFrame,
              onStartRename: setRenamingFrameId,
              onRename: renameFrame,
              onFit: fitFrame,
              onDelete: (id) => deleteFrames([id]),
              onAdd: addFrame,
              canMakeFrame: selectedForFrame.length > 0,
              onMakeFromSelection: makeFrameFromSelection
            }}
          />
        )}
        <div className="canvas-stage">
        <div
          onDoubleClickCapture={(event) => {
            // The first double-click on a drawn shape (database, queue, cloud, person) only enters its group; the label opens on the next.
            const target = event.target
            const api = excalidrawAPIRef.current
            const inShape = (): boolean => !!api?.getAppState().editingGroupId?.endsWith(':shape')
            if (!event.isTrusted || !(target instanceof Element) || inShape()) return
            // A double-click inside a shape writes the shape's own text, even where the shape is see-through: Excalidraw would
            // put a loose text over it. A shape in a group keeps the group's way, above.
            if (api && target instanceof HTMLCanvasElement && target.classList.contains('interactive') && !api.getAppState().editingTextElement) {
              const container = containerAt(api.getSceneElements(), toScene(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()))
              if (container && container.groupIds.length === 0) {
                event.preventDefault()
                event.stopPropagation()
                api.updateScene({ appState: { selectedElementIds: { [container.id]: true } } })
                // Enter on a selected shape opens its text; Excalidraw hears keys on its own container, not on the page.
                setTimeout(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })), 0)
                return
              }
            }
            setTimeout(() => {
              if (inShape()) target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: event.clientX, clientY: event.clientY, detail: 2 }))
            }, 0)
          }}
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest('.context-menu [data-testid="objectsSnapMode"], .context-menu [data-testid="gridMode"]')) snapAsked()
            if (event.target instanceof Element && event.target.closest('.selected-shape-actions button[aria-label="Delete"]') && deleteSelectedFramesRef.current()) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          onPointerDownCapture={(event) => {
            userInteractedRef.current = true
            const api = excalidrawAPIRef.current
            if (api && event.button === 0 && (event.ctrlKey || event.metaKey)) {
              const link = linkAt(api.getSceneElements(), toScene(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()))
              if (followLink(link)) {
                event.preventDefault()
                event.stopPropagation()
                return
              }
            }
            // Alt (Option) and a click on the canvas opens the source of what is under the pointer. It opens when the button comes
            // up where it went down, so that Alt+drag still duplicates.
            const onCanvas = event.target instanceof Element && event.target.matches('canvas.interactive')
            if (api && onCanvas && event.button === 0 && event.altKey && !event.ctrlKey && !event.metaKey) {
              const { clientX, clientY } = event
              const found = evidenceAt(api.getSceneElements(), toScene(clientX, clientY, event.currentTarget.getBoundingClientRect()), 6 / api.getAppState().zoom.value)
              const url = found ? evidenceUrl(evidenceTemplate, found) : null
              if (url) {
                const press = new AbortController()
                window.addEventListener('pointerup', (up) => {
                  press.abort()
                  if (Math.hypot(up.clientX - clientX, up.clientY - clientY) < 5) openSource(url)
                }, { capture: true, signal: press.signal })
                window.addEventListener('pointercancel', () => press.abort(), { capture: true, signal: press.signal })
              }
            }
            setOpenCommentId(null)
            setCommentDraft(null)
          }}
          onContextMenuCapture={(event) => {
            // A comment is Ctrl+right-click (Cmd on a Mac) and a plain right-click is Excalidraw's menu, or the other way round by the
            // setting. The menu key and a touch long-press are always the menu. With the setting on, only the canvas and a frame's
            // name comment, so text fields keep their own menu.
            if (readOnly || (event.ctrlKey || event.metaKey) === rightClickComments || event.button !== 2) return
            if (rightClickComments && !(event.target instanceof Element && event.target.matches('canvas.interactive, [id*="-frame-name-"]'))) return
            event.preventDefault()
            event.stopPropagation()
            // Excalidraw's own handler clears the pressed state; without it the canvas stays busy and holds agent updates.
            excalidrawAPIRef.current?.updateScene({ appState: { cursorButton: 'up' }, captureUpdate: CaptureUpdateAction.NEVER })
            startCommentDraft(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect())
          }}
          onPointerUp={() => {
            // After Excalidraw has applied a resize: a stretched participant keeps its title box and only its lifeline grows.
            setTimeout(() => {
              const api = excalidrawAPIRef.current
              const restored = api ? withParticipantsRestored(api.getSceneElements()) : null
              if (api && restored) api.updateScene({ elements: restored, captureUpdate: CaptureUpdateAction.IMMEDIATELY })
            }, 30)
          }}
          onKeyDownCapture={(event) => {
            userInteractedRef.current = true
            const mod = event.ctrlKey || event.metaKey
            if ((event.altKey && !mod && event.code === 'KeyS') || (mod && event.code === 'Quote')) snapAsked()
          }}
          // A file can be dropped, or pasted, on a page that has had no click or key.
          onDropCapture={() => {
            userInteractedRef.current = true
          }}
          onPasteCapture={() => {
            userInteractedRef.current = true
          }}
          style={{ width: '100%', height: '100%' }}
        >
          <Excalidraw
            // Controlled: Excalidraw resets to light when an action result
            // omits the theme and no theme prop is set (e.g. copy element link).
            theme={theme}
            UIOptions={UI_OPTIONS}
            viewModeEnabled={sceneLoadStatus !== 'ready' || locked}
            excalidrawAPI={(api: ExcalidrawAPIRefValue) => setExcalidrawAPI(api)}
            onLinkOpen={(element, event) => { if (followLink(element.link)) event.preventDefault() }}
            onPaste={(data) => {
              pastedRef.current = data.elements ?? null
              return true
            }}
            onDuplicate={(next, prev) => {
              const pasted = pastedRef.current
              pastedRef.current = null
              return withCopiesRelinked(next, prev, pasted, excalidrawAPIRef.current?.getAppState().selectedElementIds ?? {})
            }}
            onChange={(changedElements, appState) => {
              if (appState?.theme && appState.theme !== theme) {
                setTheme(appState.theme)
                try {
                  window.localStorage?.setItem('daigram-theme', appState.theme)
                } catch (error) {
                  console.warn('Failed to save theme to localStorage:', error)
                }
              }
              const snapped: Snap = appState.gridModeEnabled ? 'grid' : appState.objectsSnapModeEnabled ? 'objects' : 'off'
              if (snapped !== snap) {
                if (snapAskedRef.current) {
                  setSnap(snapped)
                  try { window.localStorage.setItem('daigram-snap', snapped) } catch { /* per-viewer convenience only */ }
                } else excalidrawAPIRef.current?.updateScene({ appState: snapState(snap), captureUpdate: CaptureUpdateAction.NEVER })
              }
              if (appState?.selectedElementIds && websocketRef.current?.readyState === WebSocket.OPEN) {
                const selectedIds = Object.keys(appState.selectedElementIds)
                  .filter((id) => appState.selectedElementIds[id])
                  .sort()
                const serialized = selectedIds.join(',')
                if (serialized !== lastReportedSelectionRef.current) {
                  lastReportedSelectionRef.current = serialized
                  try {
                    websocketRef.current.send(
                      JSON.stringify({
                        type: 'selection_updated',
                        selectedElementIds: selectedIds
                      })
                    )
                  } catch (error) {
                    console.warn('Failed to report selection update:', error)
                  }
                }
              }
              // An arrow just changed from an elbow arrow keeps the elbow's bindings, which a move would turn into the shapes' centres.
              const plain = withPlainBindings(changedElements)
              // A subtext goes where its shape goes, and with it.
              const subtexted = withSubtextsFollowing(plain ?? changedElements) ?? plain
              // A text background is fitted to its text.
              const backed = withTextBackgroundsFollowing(subtexted ?? changedElements) ?? subtexted
              const followed = withShapeLabelsPlaced(backed ?? changedElements, appState.editingTextElement?.id) ?? backed
              if (followed) excalidrawAPIRef.current?.updateScene({ elements: followed, captureUpdate: CaptureUpdateAction.NEVER })
              if (deferredSceneMessagesRef.current.length > 0) void flushDeferredSceneMessages()
              // Excalidraw calls onChange after every re-render, so redraw only when something the overlays depend on
              // changed. Otherwise each redraw triggers the next one and the auto-sync debounce never settles.
              const anchored = anchoredIdsRef.current
              const badged = new Set(changedElements.filter((e) => e.customData?.evidence || e.customData?.description).map((e) => e.id))
              const carriesBadge = (e: (typeof changedElements)[number]): boolean => badged.has(e.id) || ('containerId' in e && badged.has(e.containerId ?? ''))
              const watched = changedElements
                .filter((e) => !e.isDeleted && (e.type === 'frame' || anchored.has(e.id) || carriesBadge(e)))
                .map((e) => `${e.id}:${e.x}:${e.y}:${e.width}:${e.height}:${(e as { name?: string | null }).name ?? ''}:${e.customData?.frameOrder ?? ''}${carriesBadge(e) ? `:${e.version}:${JSON.stringify([e.customData?.evidence, e.customData?.description])}` : ''}`)
                .join(',')
              const view = trackViewRef.current
                ? [appState.scrollX, appState.scrollY, appState.zoom.value, appState.width, appState.height].join('|')
                : ''
              const signature = `${view}#${Object.keys(appState.selectedElementIds).join(',')}#${watched}`
              if (signature !== viewSignatureRef.current && !viewFrameRef.current) {
                viewSignatureRef.current = signature
                viewFrameRef.current = requestAnimationFrame(() => {
                  viewFrameRef.current = 0
                  setViewTick((tick) => tick + 1)
                })
              }
              scheduleAutoSync()
            }}
            initialData={{
              elements: [],
              appState: {
                theme,
                ...snapState(snap),
                // A picture that carries its scene can be opened again; the export dialog still lets the user turn it off.
                exportEmbedScene: true
              }
            }}
          >
          </Excalidraw>
        </div>
        {dimFrames && activeFrame && viewState && (() => {
          const frame = frames.find((p) => p.id === activeFrame)!
          const at = sceneToLayer({ x: frame.x, y: frame.y })
          const zoom = viewState.zoom.value
          return (
            <div className="frame-dim-layer">
              <div className="frame-dim" style={{ left: at.x, top: at.y - 30, width: frame.width * zoom, height: frame.height * zoom + 30 }} />
            </div>
          )
        })()}
        {sceneLoadStatus === 'ready' && !readOnly && canvasId === 'main' && sceneElements.every((e) => e.isDeleted) && <TutorialHint onOpen={() => void switchCanvas('tutorial')} />}
        {actionable && viewState && (() => {
          const change = (elements: readonly ExcalidrawElement[], select?: string): void => {
            excalidrawAPI?.updateScene({ elements: [...elements], ...(select ? { appState: { selectedElementIds: { [select]: true } } } : {}), captureUpdate: CaptureUpdateAction.IMMEDIATELY })
            setViewTick((tick) => tick + 1)
          }
          const isText = actionable.type === 'text'
          const card = (
            <ElementActions
              id={actionable.id}
              link={actionable.link}
              frames={frames.map((f) => ({ id: f.id, name: f.name }))}
              locked={locked}
              inPanel={!!panelSlot}
              subtext={isText || !single ? undefined : subtextOf(sceneElements, actionable.id)?.text ?? ''}
              background={isText ? textBackgroundFill(sceneElements, actionable) ?? null : undefined}
              canvasFill={viewState.viewBackgroundColor}
              described={!!descriptionOf(actionable)}
              onDescribe={() => setDescribing({ id: actionable.id, editing: !locked })}
              onCopyLink={() => void navigator.clipboard?.writeText(`${window.location.origin}${window.location.pathname}?element=${actionable.id}`)}
              onSetLink={(link) => change(sceneElements.map((e) => (e.id === actionable.id ? touch(e, { link }) : e)))}
              onSubtext={(text) => change(withSubtext(sceneElements, actionable, text).scene)}
              onBackground={(on, fill = viewState.viewBackgroundColor) => change(withTextBackground(sceneElements, actionable as ExcalidrawTextElement, on, fill))}
            />
          )
          return panelSlot ? createPortal(card, panelSlot) : card
        })()}
        {!locked && sceneLoadStatus === 'ready' && viewState && (() => {
          const table = tableAt(sceneElements, viewState.selectedElementIds)
          if (!table) return null
          const at = sceneToLayer({ x: table.card.x + table.card.width / 2, y: table.card.y + table.card.height })
          const change = (next: (elements: readonly ExcalidrawElement[], table: Table) => ExcalidrawElement[]): void => {
            excalidrawAPI?.updateScene({ elements: next(sceneElements, table), captureUpdate: CaptureUpdateAction.IMMEDIATELY })
            setViewTick((tick) => tick + 1)
          }
          return (
            <div className="frame-dim-layer">
              <TableControls x={at.x} y={at.y} canRemove={table.rows.length > 0} onAdd={() => change(withRowAdded)} onRemove={() => change(withLastRowRemoved)} />
            </div>
          )
        })()}
        {trail.length > 0 && <button className="link-back" onClick={goBack} title="Back to where the link was followed from (Alt+Left, with nothing selected)">← Back</button>}
        {sceneLoadStatus === 'ready' && viewState && (
          <DescriptionCards
            elements={sceneElements}
            open={describing}
            onOpen={setDescribing}
            onSave={(id, description) => {
              excalidrawAPI?.updateScene({ elements: sceneElements.map((e) => (e.id === id ? touch(e, { customData: withDescription(e, description) }) : e)), captureUpdate: CaptureUpdateAction.IMMEDIATELY })
              setViewTick((tick) => tick + 1)
            }}
            locked={locked}
            selected={viewState.selectedElementIds}
            toScreen={sceneToLayer}
            zoom={viewState.zoom.value}
          />
        )}
        {sceneLoadStatus === 'ready' && (
          <EvidenceBadges
            elements={sceneElements}
            template={evidenceTemplate}
            selected={viewState?.selectedElementIds ?? {}}
            toScreen={sceneToLayer}
            zoom={viewState?.zoom.value ?? 1}
          />
        )}
        {/* A host names itself or has links; without one there is nobody to ask. */}
        {!readOnly && !locked && (host?.name || navLinks.length > 0) && <FrameLinks canvasId={canvasId} elements={sceneElements} toScreen={sceneToLayer} buttons={sceneLoadStatus === 'ready'} />}
        {!readOnly && <CommentLayer
          comments={comments}
          anchors={comments.length > 0 ? new Map(excalidrawAPI?.getSceneElements().map((e) => [e.id, { x: e.x, y: e.y, width: e.width, height: e.height }]) ?? []) : NO_ANCHORS}
          toScreen={sceneToLayer}
          openId={openCommentId}
          draft={commentDraft}
          showResolved={showResolvedComments}
          onOpen={focusComment}
          onCreate={(text) => void createComment(text)}
          onCancelDraft={() => setCommentDraft(null)}
          onReply={replyToComment}
          onResolve={(id) => setCommentStatus(id, 'resolve')}
          onReopen={(id) => setCommentStatus(id, 'reopen')}
          onDelete={deleteComment}
          onAskAi={askAi}
        />}
        {commentNotice && <div className="comment-notice" role="status">{commentNotice}</div>}
        </div>
        {/* Beside the canvas, not over it: over it, a panel covers Excalidraw's Library and what is drawn there. */}
        {!readOnly && commentsPanelOpen && (
          <CommentPanel
            comments={comments}
            showResolved={showResolvedComments}
            onShowResolved={setShowResolvedComments}
            onOpen={focusComment}
            onCopyPrompt={() => void copyAgentPrompt()}
            onAskAi={askAi}
            rightClickComments={rightClickComments}
            hasMouse={hasMouse}
          />
        )}
        {!readOnly && <AiDrawer
          canvasId={canvasId}
          open={aiOpen}
          activeFrame={frames.find((f) => f.id === activeFrame) ?? null}
          request={aiRequest}
          scene={(frame) => {
            const api = excalidrawAPIRef.current
            const complete = !!api && sceneLoadStatusRef.current === 'ready' && deferredSceneMessagesRef.current.length === 0 && !flushingDeferredRef.current
            return complete ? copyScene(api.getSceneElements(), api.getFiles(), frame) : null
          }}
          onClose={() => setAiOpen(false)}
        />}
      </div>
    </div>
  )
}

export default App
