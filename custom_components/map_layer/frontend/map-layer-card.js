const DEFAULT_BASE_LAYER = {
  title: "Base map",
  url_template: "",
  attribution: "",
  opacity: 1,
};

const DEFAULT_CENTER = [0, 0];
const DEFAULT_ZOOM = 2;
const DEFAULT_MAP_HEIGHT = 560;
const DEFAULT_LAYER_OPACITY = 0.65;
const RELATIVE_TIME_LABEL_MAX_MINUTES = 180;
const LIVE_TIME_VALUE = "__map_layer_live__";
const DEFAULT_PLAYBACK_INTERVAL_MS = 900;
const DEFAULT_PRELOAD_FRAMES = 2;
const LEAFLET_BASE_PATH = "/api/map_layer/static/vendor/leaflet";
let leafletLoadPromise;

class MapLayerCard extends HTMLElement {
  static getConfigElement() {
    return document.createElement("map-layer-card-editor");
  }

  static getStubConfig() {
    return {
      type: "custom:map-layer-card",
      title: "Map Layers",
    };
  }

  setConfig(config) {
    this._config = config || {};
    this._clearTemplateRefreshTimer();
    this._clearLayerRefreshTimer();
    this._clearPlaybackTimer();
    this._destroyMap();
    this._layers = null;
    this._loadPromise = null;
    this._layerState = new Map();
    this._tileTemplates = new Map();
    this._preloadedTileTemplates = new Map();
    this._leafletLayers = new Map();
    this._leafletOverlayGroups = new Map();
    this._leafletLayerControl = null;
    this._leafletTimeControl = null;
    this._leafletTimeControlContainer = null;
    this._leafletControlLayers = new Map();
    this._leafletControlKeys = new WeakMap();
    this._globalTime = this._config.time || "";
    this._templateRequestId = 0;
    this._templateRefreshTimer = null;
    this._preloadRequestId = 0;
    this._layerRefreshTimer = null;
    this._playbackTimer = null;
    this._playingTimeline = false;
    this._followLatestTime = !this._config.time;
    this._mapRenderId = 0;
    this._tileLoading = false;
    this._error = null;
    this._map = null;
    this._mapContainer = null;
    this._markerLayer = null;
    this._markerSignature = "";
    this._baseLeafletLayer = null;
    this._leafletOverlayGroups = new Map();
    this._leafletTimeControl = null;
    this._leafletTimeControlContainer = null;
    this._syncingLeafletControl = false;
    this._fullscreenChangeHandler = () => this._handleFullscreenChange();
    this._viewCenter = this._normalizeCenter(this._config.center);
    this._viewZoom = this._clampZoom(Number(this._config.zoom ?? DEFAULT_ZOOM));
    this._render();
    if (this._hass) {
      this._loadPromise = this._loadLayers();
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._loadPromise) {
      this._loadPromise = this._loadLayers();
    }
    this._syncMarkers();
  }

  disconnectedCallback() {
    document.removeEventListener("fullscreenchange", this._fullscreenChangeHandler);
    this._clearTemplateRefreshTimer();
    this._clearLayerRefreshTimer();
    this._clearPlaybackTimer();
    this._destroyMap();
  }

  getCardSize() {
    return 6;
  }

  async _loadLayers() {
    const previous = this._map && this._layers;
    this._preloadRequestId += 1;
    try {
      const result = await this._hass.callWS({ type: "map_layer/list_layers" });
      this._layers = result.layers || [];
      this._initializeLayerState();
      this._error = null;
    } catch (err) {
      this._error = err && err.message ? err.message : String(err);
      if (previous) {
        this._scheduleLayerRefresh();
        return;
      }
      this._layers = [];
      this._render();
      return;
    }
    if (previous) {
      this.querySelector(".layer-notices").innerHTML =
        this._renderZoomWarnings() + this._renderMapNotice();
    } else {
      this._render();
    }
    await this._refreshVisibleTemplates({ previous });
    this._scheduleLayerRefresh();
  }

  _initializeLayerState() {
    const configuredLayers = this._configuredLayers();
    const visibleKeys = new Set(
      Array.isArray(this._config.visible_layers) ? this._config.visible_layers : []
    );

    this._layers.forEach((layer, index) => {
      const key = this._layerKey(layer);
      const current = this._layerState.get(key);
      const configured = configuredLayers.find(
        (item) => this._layerKey(item) === key || item.key === key
      );
      const configuredVisible =
        configured && Object.prototype.hasOwnProperty.call(configured, "visible")
          ? Boolean(configured.visible)
          : visibleKeys.size
            ? visibleKeys.has(key)
            : index === 0;

      this._layerState.set(key, {
        visible: current?.visible ?? configuredVisible,
        opacity: this._normalizeOpacity(
          current?.opacity ?? configured?.opacity ?? DEFAULT_LAYER_OPACITY
        ),
      });
    });

    for (const key of [...this._layerState.keys()]) {
      if (!this._layers.some((layer) => this._layerKey(layer) === key)) {
        this._layerState.delete(key);
        this._tileTemplates.delete(key);
      }
    }
    this._syncGlobalTime();
  }

  async _refreshVisibleTemplates({ timeOnly = false, previous } = {}) {
    if (!this._hass || !this._layers) return;

    const requestId = ++this._templateRequestId;
    this._clearTemplateRefreshTimer();
    this._syncGlobalTime();
    const visibleLayers = this._layers.filter((layer) => this._stateFor(layer).visible);
    const refreshLayers = timeOnly
      ? visibleLayers.filter((layer) => this._layerHasTimeDimension(layer))
      : visibleLayers;

    if (timeOnly && !refreshLayers.length) {
      this._syncLeafletLayers();
      return;
    }

    const showLoading = !previous && !timeOnly && Boolean(refreshLayers.length);
    if (showLoading) {
      this._tileLoading = true;
      this._setMapLoading(true);
    }

    const nextTemplates = timeOnly ? new Map(this._tileTemplates) : new Map();
    const templateExpiries = [];

    try {
      await Promise.all(
        refreshLayers.map(async (layer) => {
          const time = this._layerHasTimeDimension(layer)
            ? this._resolveLayerTime(layer)
            : null;
          const key = this._layerKey(layer);
          const current = this._tileTemplates.get(key);
          const oldLayer = previous?.find((item) => this._layerKey(item) === key);
          if (oldLayer && current && Date.parse(current.expires_at) > Date.now() + 30_000 &&
              (current.dimensions?.time ?? null) === time &&
              JSON.stringify(oldLayer) === JSON.stringify(layer)) {
            nextTemplates.set(key, current);
            templateExpiries.push(this._templateRefreshAt(current));
            return;
          }
          const cacheKey = time ? this._templateCacheKey(layer, time) : "";
          const preloaded = cacheKey ? this._preloadedTileTemplates.get(cacheKey) : null;
          const template = preloaded || await this._requestTileTemplate(layer, time);

          nextTemplates.set(this._layerKey(layer), template);
          templateExpiries.push(this._templateRefreshAt(template));
        })
      );

      if (requestId === this._templateRequestId) {
        this._tileTemplates = nextTemplates;
        this._dropUnusedPreloadedTemplates();
        this._error = null;
        this._scheduleTemplateRefresh([
          ...this._existingTemplateExpiries(nextTemplates, refreshLayers),
          ...templateExpiries,
        ]);
        this._syncLeafletLayers();
        this._scheduleTimelinePreload();
      }
    } catch (err) {
      if (requestId === this._templateRequestId) {
        this._error = err && err.message ? err.message : String(err);
      }
    } finally {
      if (requestId === this._templateRequestId) {
        if (showLoading) {
          this._tileLoading = false;
          this._setMapLoading(false);
        }
      }
    }
  }

  _render() {
    this.innerHTML = `
      ${this._styles()}
      ${this._renderMap()}
    `;
    this._attachListeners();
    this._scheduleMapUpdate();
  }

  _renderMap() {
    return `
      <div class="map-section">
        <div class="map-shell">
          <div
            class="map"
            style="min-height: ${this._escape(this._mapHeight())}px"
            aria-label="Map layer preview"
          >
            <div class="leaflet-map"></div>
            <div class="layer-notices">${this._renderZoomWarnings()}${this._renderMapNotice()}</div>
            <div class="map-status tile-status" role="status" ${this._tileLoading ? "" : "hidden"}>Loading map tiles...</div>
            <button class="fullscreen-button" type="button" title="Toggle fullscreen" aria-label="Toggle fullscreen">⛶</button>
          </div>
        </div>
      </div>
    `;
  }

  _renderMapNotice() {
    if (this._error) {
      return `<div class="map-status error" role="status">${this._escape(this._error)}</div>`;
    }
    if (this._layers === null) {
      return `<div class="map-status" role="status">Loading layers...</div>`;
    }
    if (!this._layers.length) {
      return `<div class="map-status" role="status">No map layers registered.</div>`;
    }
    return "";
  }

  _renderGlobalTimeControl() {
    const values = this._timeControlValues();
    if (!values.length) return "";

    const index = this._timeControlIndex(values);
    const playing = this._playingTimeline ? "Pause" : "Play";
    return `
      <label class="global-time-label">
        <span>Time frame</span>
        <button class="time-play-button" type="button" aria-label="${playing} timeline">${playing}</button>
        <input
          class="time-slider global-time-slider"
          type="range"
          min="0"
          max="${this._escape(values.length - 1)}"
          step="1"
          value="${this._escape(index)}"
          aria-label="Map time frame"
        >
        <output>${this._escape(this._formatTimeFrameLabel(values[index], values))}</output>
      </label>
    `;
  }

  _renderZoomWarnings() {
    const zoom = this._zoom();
    return (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .filter((layer) => zoom < layer.min_zoom || zoom > layer.max_zoom)
      .map(
        (layer, index) => `
          <div class="map-status layer-status" style="top: ${this._escape(44 + index * 34)}px">
            ${this._escape(layer.title)} supports ${this._escape(this._layerZoomLabel(layer))}
          </div>
        `
      )
      .join("");
  }

  _renderLayerControl(layer) {
    const key = this._layerKey(layer);
    const state = this._stateFor(layer);
    const time = layer.dimensions && layer.dimensions.time;
    const active = state.visible ? " active" : "";
    const resolvedTime = time && state.visible ? this._resolveLayerTime(layer) : "";

    return `
      <div class="layer${active}" data-layer-key="${this._escape(key)}">
        <div class="layer-heading">
          <label class="toggle-label">
            <input
              class="layer-toggle"
              type="checkbox"
              data-layer-key="${this._escape(key)}"
              ${state.visible ? "checked" : ""}
            >
            <span>${this._escape(layer.title)}</span>
          </label>
          <span class="opacity-value">${this._escape(Math.round(state.opacity * 100))}%</span>
        </div>
        <div class="meta">
          ${this._escape(layer.provider_id)} / ${this._escape(layer.layer_id)}
          - ${this._escape(layer.kind)}
          - ${this._escape(this._layerZoomLabel(layer))}
        </div>
        <label class="opacity-label">
          <span>Opacity</span>
          <input
            class="opacity-slider"
            type="range"
            min="0"
            max="100"
            step="5"
            value="${this._escape(Math.round(state.opacity * 100))}"
            data-layer-key="${this._escape(key)}"
            ${state.visible ? "" : "disabled"}
          >
        </label>
        ${time ? this._renderLayerTimeSummary(resolvedTime, state.visible) : ""}
        <div class="meta">${this._escape(layer.attribution)}</div>
      </div>
    `;
  }

  _renderLayerTimeSummary(time, visible) {
    return `
      <div class="layer-time meta">
        ${visible && time ? `Using frame ${this._escape(this._formatTimeFrameLabel(time))}` : "Uses the map time frame"}
      </div>
    `;
  }

  _layerHasTimeDimension(layer) {
    return Boolean(layer.dimensions?.time?.values?.length);
  }

  _layerZoomLabel(layer) {
    const minZoom = Number(layer.min_zoom);
    const maxZoom = Number(layer.max_zoom);
    const maxNativeZoom = Number(layer.max_native_zoom);
    const displayRange = `zoom ${this._zoomLabelValue(minZoom)}-${this._zoomLabelValue(maxZoom)}`;

    if (Number.isFinite(maxNativeZoom) && Number.isFinite(maxZoom) && maxNativeZoom < maxZoom) {
      return `${displayRange} (native to ${this._zoomLabelValue(maxNativeZoom)})`;
    }
    return displayRange;
  }

  _zoomLabelValue(value) {
    return Number.isFinite(value) ? Math.round(value) : "?";
  }

  async _requestTileTemplate(layer, time) {
    const dimensions = {};
    if (time) dimensions.time = time;

    const request = {
      type: "map_layer/get_tile_template",
      provider_id: layer.provider_id,
      layer_id: layer.layer_id,
      dimensions,
      options: {},
    };
    const bounds = this._configuredLayerBounds(layer);
    if (bounds) request.bounds = bounds;

    return await this._hass.callWS(request);
  }

  _scheduleTimelinePreload() {
    const preloadFrames = this._preloadFrameCount();
    if (!preloadFrames || !this._hass || !this._layers) return;

    const layers = this._layers
      .filter((layer) => this._stateFor(layer).visible)
      .filter((layer) => this._layerHasTimeDimension(layer));
    if (!layers.length) return;

    const values = this._timeControlValues();
    const startIndex = this._timeControlIndex(values);
    const preloadValues = [];
    for (let offset = 1; offset <= preloadFrames && offset < values.length; offset += 1) {
      preloadValues.push(values[(startIndex + offset) % values.length]);
    }
    if (!preloadValues.length) return;

    const requestId = ++this._preloadRequestId;
    window.setTimeout(() => {
      this._preloadTimelineTemplates(requestId, layers, preloadValues);
    }, 0);
  }

  async _preloadTimelineTemplates(requestId, layers, values) {
    try {
      await Promise.all(
        layers.flatMap((layer) =>
          values.map(async (value) => {
            if (requestId !== this._preloadRequestId) return;
            const time = value === LIVE_TIME_VALUE
              ? layer.dimensions?.time?.default
              : value;
            if (!time || !(layer.dimensions?.time?.values || []).includes(time)) return;

            const cacheKey = this._templateCacheKey(layer, time);
            const existing = this._preloadedTileTemplates.get(cacheKey);
            if (existing && this._templateRefreshAt(existing) > Date.now() + 30_000) {
              return;
            }

            const template = await this._requestTileTemplate(layer, time);
            if (requestId === this._preloadRequestId) {
              this._preloadedTileTemplates.set(cacheKey, template);
            }
          })
        )
      );
    } catch (_err) {
      // Preloading is opportunistic; active frame requests surface real errors.
    }
  }

  _preloadFrameCount() {
    const configured = Number(this._config.preload_frames);
    if (Number.isFinite(configured) && configured >= 0) {
      return Math.min(12, Math.floor(configured));
    }
    return DEFAULT_PRELOAD_FRAMES;
  }

  _templateCacheKey(layer, time) {
    return `${this._layerKey(layer)}\n${time}\n${JSON.stringify(this._configuredLayerBounds(layer) || null)}`;
  }

  _dropUnusedPreloadedTemplates() {
    const activeTimes = new Set();
    for (const layer of this._layers || []) {
      if (!this._stateFor(layer).visible || !this._layerHasTimeDimension(layer)) continue;
      for (const time of layer.dimensions.time.values) {
        activeTimes.add(this._templateCacheKey(layer, time));
      }
    }
    for (const key of this._preloadedTileTemplates.keys()) {
      if (!activeTimes.has(key)) this._preloadedTileTemplates.delete(key);
    }
  }

  _attachListeners() {
    this.querySelectorAll(".layer-toggle").forEach((toggle) => {
      toggle.addEventListener("change", async (event) => {
        const key = event.target.dataset.layerKey;
        const state = this._layerState.get(key);
        if (!state) return;
        state.visible = event.target.checked;
        this._syncGlobalTime();
        this._updateLayerControlState(key);
        await this._refreshVisibleTemplates();
        this._scheduleLayerRefresh();
      });
    });

    this.querySelectorAll(".opacity-slider").forEach((slider) => {
      slider.addEventListener("input", (event) => {
        const key = event.target.dataset.layerKey;
        const state = this._layerState.get(key);
        if (!state) return;
        state.opacity = this._normalizeOpacity(Number(event.target.value) / 100);
        const value = event.target.closest(".layer")?.querySelector(".opacity-value");
        if (value) value.textContent = `${Math.round(state.opacity * 100)}%`;
        this._applyLayerOpacity(key);
      });
    });

    this.querySelector(".fullscreen-button")?.addEventListener("click", () => {
      this._toggleFullscreen();
    });

    this.querySelector(".time-play-button")?.addEventListener("click", async () => {
      await this._toggleTimelinePlayback();
    });

    this.querySelector(".global-time-slider")?.addEventListener("input", async (event) => {
      this._stopTimelinePlayback();
      await this._selectTimelineControlValue(Number(event.target.value));
    });
  }

  _scheduleMapUpdate() {
    if (!this.querySelector(".leaflet-map")) return;
    const renderId = ++this._mapRenderId;
    requestAnimationFrame(() => this._updateLeafletMap(renderId));
  }

  async _updateLeafletMap(renderId) {
    const container = this.querySelector(".leaflet-map");
    if (!container || renderId !== this._mapRenderId) return;

    try {
      const L = await this._loadLeaflet();
      if (!this.isConnected || renderId !== this._mapRenderId) return;
      this._leaflet = L;
      this._createLeafletMap(L, container);
      this._syncLeafletLayers();
      requestAnimationFrame(() => this._map?.invalidateSize());
      document.removeEventListener("fullscreenchange", this._fullscreenChangeHandler);
      document.addEventListener("fullscreenchange", this._fullscreenChangeHandler);
    } catch (err) {
      this._error = err && err.message ? err.message : String(err);
      this._render();
    }
  }

  _createLeafletMap(L, container) {
    this._destroyMap();
    this._mapContainer = container;
    this._leafletLayers = new Map();
    this._leafletOverlayGroups = new Map();
    this._leafletLayerControl = null;
    this._leafletTimeControl = null;
    this._leafletTimeControlContainer = null;
    this._leafletControlLayers = new Map();
    this._leafletControlKeys = new WeakMap();
    this._baseLeafletLayer = null;
    this._markerLayer = null;

    const map = L.map(container, {
      attributionControl: true,
      crs: L.CRS.EPSG3857,
      fadeAnimation: false,
      center: this._center(),
      zoom: this._zoom(),
      minZoom: 0,
      maxZoom: this._maxZoom(),
      zoomControl: true,
      worldCopyJump: false,
    });

    this._ensurePane(map, "map-layer-overlays", 300, "none");
    this._ensurePane(map, "map-layer-markers", 600, "auto");

    map.on("moveend zoomend", () => {
      const center = map.getCenter();
      this._viewCenter = [center.lat, center.lng];
      this._viewZoom = this._clampZoom(map.getZoom());
    });
    map.on("overlayadd", (event) => this._handleLeafletOverlayToggle(event, true));
    map.on("overlayremove", (event) => this._handleLeafletOverlayToggle(event, false));

    this._map = map;
  }

  _syncLeafletLayers() {
    const L = this._leaflet || window.L;
    if (!this._map || !L) return;
    const base = this._baseLayer();

    if (base.url_template && !this._baseLeafletLayer) {
      this._baseLeafletLayer = L.tileLayer(base.url_template, {
        attribution: base.attribution || "",
        keepBuffer: 4,
        maxNativeZoom: base.max_native_zoom,
        maxZoom: 19,
        minZoom: 0,
        noWrap: Boolean(base.no_wrap),
        opacity: base.opacity,
        tileSize: base.tile_size || 256,
        updateWhenIdle: false,
      }).addTo(this._map);
    }

    const activeLayers = (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .sort((left, right) => this._layerZIndex(left) - this._layerZIndex(right));

    this._applyMapZoomLimits();

    const activeKeys = new Set(activeLayers.map((layer) => this._layerKey(layer)));

    for (const [key, tileLayer] of this._leafletLayers) {
      if (!activeKeys.has(key)) {
        this._removeLeafletTileLayer(key, tileLayer);
        this._leafletLayers.delete(key);
        const group = this._leafletOverlayGroups.get(key);
        if (group && this._map.hasLayer(group)) {
          group.eachLayer?.((layer) => this._removeLeafletTileLayer(key, layer));
          this._syncingLeafletControl = true;
          try {
            this._map.removeLayer(group);
          } finally {
            this._syncingLeafletControl = false;
          }
        }
      }
    }

    activeLayers.forEach((layer) => {
      const key = this._layerKey(layer);
      const template = this._tileTemplates.get(key);
      if (!template) return;
      const urlTemplate = this._tileTemplateUrl(template);
      if (!urlTemplate) return;

      const paneName = this._overlayPaneName(key);
      this._ensurePane(this._map, paneName, this._layerPaneZIndex(layer), "none");
      const group = this._ensureLeafletOverlayGroup(L, key);
      if (!this._map.hasLayer(group)) {
        this._syncingLeafletControl = true;
        try {
          group.addTo(this._map);
        } finally {
          this._syncingLeafletControl = false;
        }
      }
      const state = this._stateFor(layer);
      const existing = this._leafletLayers.get(key);
      const boundsSignature = this._boundsSignature(template.bounds);
      if (existing) {
        if (existing._mapLayerVisible !== false) {
          existing.setOpacity(state.opacity);
        }
        if (
          existing._map &&
          existing._url === urlTemplate &&
          existing._mapLayerBounds === boundsSignature
        ) {
          return;
        }
      }

      const tileLayerOptions = {
        attribution: layer.attribution || "",
        keepBuffer: 4,
        maxNativeZoom: layer.max_native_zoom,
        maxZoom: layer.max_zoom,
        minZoom: layer.min_zoom,
        opacity: existing ? 0 : state.opacity,
        pane: paneName,
        tileSize: layer.tile_size || 256,
        updateWhenIdle: false,
      };
      if (template.bounds) {
        tileLayerOptions.bounds = L.latLngBounds(template.bounds);
      }

      const tileLayer = L.tileLayer(urlTemplate, tileLayerOptions);
      tileLayer._mapLayerBounds = boundsSignature;
      tileLayer._mapLayerVisible = !existing;
      // Image errors don't distinguish missing tiles from expired credentials.
      // Renew templates on their expiry schedule, never on individual tile errors.
      if (existing) {
        const finishTransition = () => {
          if (this._leafletLayers.get(key) !== tileLayer) return;
          this._removeStaleLeafletTileLayers(key, tileLayer);
          tileLayer._mapLayerVisible = true;
          tileLayer.setOpacity(this._stateFor(layer).opacity);
        };
        tileLayer.once("load", finishTransition);
        window.setTimeout(finishTransition, 2500);
      }
      tileLayer.addTo(group);

      this._leafletLayers.set(key, tileLayer);
    });

    this._syncLeafletLayerControl(L);
    this._syncLeafletTimeControl(L);

    if (!this._markerLayer) {
      this._markerLayer = L.layerGroup().addTo(this._map);
    }
    this._syncMarkers();
  }

  _syncLeafletLayerControl(L) {
    if (!this._map || !L) return;

    if (!this._leafletLayerControl) {
      this._leafletLayerControl = L.control.layers(null, null, {
        collapsed: true,
        position: "topright",
      }).addTo(this._map);
    }

    const configuredKeys = new Set((this._layers || []).map((layer) => this._layerKey(layer)));
    for (const [key, entry] of this._leafletControlLayers) {
      if (!configuredKeys.has(key)) {
        this._leafletLayerControl.removeLayer(entry.layer);
        if (this._map.hasLayer(entry.layer)) this._map.removeLayer(entry.layer);
        this._leafletControlLayers.delete(key);
        this._leafletOverlayGroups.delete(key);
      }
    }

    this._syncingLeafletControl = true;
    try {
      (this._layers || []).forEach((layer) => {
        const key = this._layerKey(layer);
        const existing = this._leafletControlLayers.get(key);
        const layerForControl = this._ensureLeafletOverlayGroup(L, key);
        const title = layer.title || key;

        if (existing?.layer === layerForControl && existing.title === title) {
          return;
        }

        if (existing) {
          this._leafletLayerControl.removeLayer(existing.layer);
          if (existing.layer !== layerForControl && this._map.hasLayer(existing.layer)) {
            this._map.removeLayer(existing.layer);
          }
        }

        this._leafletControlKeys.set(layerForControl, key);
        this._leafletLayerControl.addOverlay(layerForControl, title);
        this._leafletControlLayers.set(key, {
          layer: layerForControl,
          title,
        });
      });
    } finally {
      this._syncingLeafletControl = false;
    }
  }

  _ensureLeafletOverlayGroup(L, key) {
    let group = this._leafletOverlayGroups.get(key);
    if (!group) {
      group = L.layerGroup();
      this._leafletOverlayGroups.set(key, group);
      this._leafletControlKeys.set(group, key);
    }
    return group;
  }

  _removeLeafletTileLayer(key, tileLayer) {
    const group = this._leafletOverlayGroups.get(key);
    if (group?.hasLayer?.(tileLayer)) {
      group.removeLayer(tileLayer);
    }
    tileLayer.off();
    tileLayer.remove();
  }

  _removeStaleLeafletTileLayers(key, currentLayer) {
    const group = this._leafletOverlayGroups.get(key);
    group?.eachLayer?.((layer) => {
      if (layer !== currentLayer) {
        this._removeLeafletTileLayer(key, layer);
      }
    });
  }

  _syncLeafletTimeControl(L) {
    if (!this._map || !L) return;

    const timelineValues = this._globalTimelineValues();
    if (!timelineValues.length) {
      if (this._leafletTimeControl) {
        this._map.removeControl(this._leafletTimeControl);
      }
      this._leafletTimeControl = null;
      this._leafletTimeControlContainer = null;
      return;
    }

    if (!this._leafletTimeControl) {
      this._leafletTimeControl = L.control({ position: "bottomleft" });
      this._leafletTimeControl.onAdd = () => {
        const container = L.DomUtil.create("div", "map-layer-time-control leaflet-control");
        L.DomEvent.disableClickPropagation(container);
        L.DomEvent.disableScrollPropagation(container);
        this._leafletTimeControlContainer = container;
        return container;
      };
      this._leafletTimeControl.addTo(this._map);
    }

    this._renderLeafletTimeControl(this._timeControlValues(timelineValues));
  }

  _renderLeafletTimeControl(values) {
    const container = this._leafletTimeControlContainer;
    if (!container) return;

    const index = this._timeControlIndex(values);
    const playing = this._playingTimeline ? "Pause" : "Play";
    container.innerHTML = `
      <label class="map-layer-time-label">
        <span>Time frame</span>
        <button class="map-layer-time-play-button" type="button" aria-label="${playing} timeline">${playing}</button>
        <input
          class="map-layer-time-slider"
          type="range"
          min="0"
          max="${this._escape(values.length - 1)}"
          step="1"
          value="${this._escape(index)}"
          aria-label="Map time frame"
        >
        <output>${this._escape(this._formatTimeFrameLabel(values[index], values))}</output>
      </label>
    `;

    container.querySelector(".map-layer-time-play-button")?.addEventListener("click", async () => {
      await this._toggleTimelinePlayback();
    });

    container.querySelector(".map-layer-time-slider")?.addEventListener("input", async (event) => {
      this._stopTimelinePlayback();
      await this._selectTimelineControlValue(Number(event.target.value), values);
    });
  }

  async _handleLeafletOverlayToggle(event, visible) {
    if (this._syncingLeafletControl) return;

    const key = this._leafletControlKeys.get(event.layer);
    const state = key ? this._layerState.get(key) : null;
    if (!state || state.visible === visible) return;

    state.visible = visible;
    await this._refreshVisibleTemplates();
  }

  _setMapLoading(isLoading) {
    const status = this.querySelector(".tile-status");
    if (status) {
      status.hidden = !isLoading;
    }
  }

  _updateLayerControlState(key) {
    const layerControl = [...this.querySelectorAll(".layer")].find(
      (element) => element.dataset.layerKey === key
    );
    const state = this._layerState.get(key);
    if (!layerControl || !state) return;

    layerControl.classList.toggle("active", state.visible);
    const opacitySlider = layerControl.querySelector(".opacity-slider");
    if (opacitySlider) {
      opacitySlider.disabled = !state.visible;
    }
  }

  _syncMarkers() {
    const L = this._leaflet || window.L;
    if (!this._markerLayer || !L) return;

    const markers = this._markers();
    const signature = JSON.stringify(markers);
    if (signature === this._markerSignature) return;
    this._markerSignature = signature;
    this._renderMarkers(L, markers);
  }

  _renderMarkers(L, markers) {
    if (!this._markerLayer) return;

    this._markerLayer.clearLayers();
    markers.forEach((marker) => {
      if (marker.html) {
        const icon = L.divIcon({
          className: marker.className || "map-layer-entity-marker",
          html: marker.html,
          iconSize: null,
        });
        const entityMarker = L.marker(marker.position, {
          icon,
          pane: "map-layer-markers",
          keyboard: false,
        });
        if (marker.entityId) {
          entityMarker.on("click", (event) => {
            L.DomEvent.stop(event);
            this._openMoreInfo(marker.entityId);
          });
        } else if (marker.popup) {
          entityMarker.bindPopup(this._textContent(marker.popup));
        }
        if (!marker.entityId && marker.tooltip) {
          entityMarker.bindTooltip(this._textContent(marker.tooltip));
        }
        entityMarker.addTo(this._markerLayer);
        return;
      }

      const circle = L.circleMarker(marker.position, {
        bubblingMouseEvents: false,
        color: marker.color,
        fillColor: marker.fillColor,
        fillOpacity: marker.fillOpacity,
        pane: "map-layer-markers",
        radius: marker.radius,
        weight: marker.weight,
      });
      if (marker.popup) circle.bindPopup(this._textContent(marker.popup));
      if (marker.tooltip) circle.bindTooltip(this._textContent(marker.tooltip));
      circle.addTo(this._markerLayer);
    });
  }

  _openMoreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", {
      detail: { entityId },
      bubbles: true,
      composed: true,
    }));
  }

  _applyLayerOpacity(key) {
    const layer = this._leafletLayers.get(key);
    const state = this._layerState.get(key);
    if (layer && state && layer._mapLayerVisible !== false) {
      layer.setOpacity(state.opacity);
    }
  }

  async _toggleFullscreen() {
    const shell = this.querySelector(".map-shell");
    if (!shell) return;

    if (document.fullscreenElement === shell) {
      await document.exitFullscreen();
      return;
    }
    await shell.requestFullscreen();
  }

  _handleFullscreenChange() {
    const shell = this.querySelector(".map-shell");
    shell?.classList.toggle("fullscreen", document.fullscreenElement === shell);
    window.setTimeout(() => this._map?.invalidateSize({ pan: false }), 0);
    window.setTimeout(() => this._map?.invalidateSize({ pan: false }), 250);
  }

  _destroyMap() {
    if (this._map) {
      this._map.remove();
    }
    this._map = null;
    this._mapContainer = null;
    this._markerLayer = null;
    this._markerSignature = "";
    this._baseLeafletLayer = null;
    this._leafletLayers = new Map();
    this._leafletOverlayGroups = new Map();
    this._leafletLayerControl = null;
    this._leafletTimeControl = null;
    this._leafletTimeControlContainer = null;
    this._leafletControlLayers = new Map();
    this._leafletControlKeys = new WeakMap();
    this._syncingLeafletControl = false;
  }

  _templateRefreshAt(template) {
    const expiresAt = Date.parse(template.expires_at || "");
    if (Number.isFinite(expiresAt)) {
      return expiresAt;
    }
    const ttlSeconds = Number(template.ttl_seconds);
    if (Number.isFinite(ttlSeconds)) {
      return Date.now() + ttlSeconds * 1000;
    }
    return Date.now() + 5 * 60 * 1000;
  }

  _scheduleTemplateRefresh(expiries) {
    const visibleCount = (this._layers || []).filter((layer) => this._stateFor(layer).visible).length;
    const validExpiries = expiries.filter((value) => Number.isFinite(value));
    if (!visibleCount || !validExpiries.length) return;

    const earliestExpiry = Math.min(...validExpiries);
    const delayMs = Math.max(10_000, earliestExpiry - Date.now() - 30_000);
    this._templateRefreshTimer = window.setTimeout(() => {
      this._refreshVisibleTemplates();
    }, delayMs);
  }

  _existingTemplateExpiries(templates, refreshedLayers) {
    const refreshedKeys = new Set(refreshedLayers.map((layer) => this._layerKey(layer)));
    const expiries = [];
    for (const [key, template] of templates) {
      if (!refreshedKeys.has(key)) {
        expiries.push(this._templateRefreshAt(template));
      }
    }
    return expiries;
  }

  _clearTemplateRefreshTimer() {
    if (!this._templateRefreshTimer) return;
    window.clearTimeout(this._templateRefreshTimer);
    this._templateRefreshTimer = null;
  }

  _scheduleLayerRefresh() {
    this._clearLayerRefreshTimer();
    const intervals = (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .map((layer) => layer.dimensions?.time?.refresh_interval_seconds)
      .filter((value) => Number.isFinite(value) && value > 0);
    if (!intervals.length) return;

    const refreshMs = Math.max(30_000, Math.min(...intervals) * 1000);
    this._layerRefreshTimer = window.setTimeout(() => {
      this._layerRefreshTimer = null;
      this._loadPromise = this._loadLayers();
    }, refreshMs);
  }

  _clearLayerRefreshTimer() {
    if (!this._layerRefreshTimer) return;
    window.clearTimeout(this._layerRefreshTimer);
    this._layerRefreshTimer = null;
  }

  async _toggleTimelinePlayback() {
    if (this._playingTimeline) {
      this._stopTimelinePlayback();
      this._syncLeafletTimeControl(this._leaflet || window.L);
      return;
    }

    this._playingTimeline = true;
    this._syncLeafletTimeControl(this._leaflet || window.L);
    await this._advanceTimelinePlayback();
  }

  _stopTimelinePlayback() {
    this._playingTimeline = false;
    this._clearPlaybackTimer();
  }

  _clearPlaybackTimer() {
    if (!this._playbackTimer) return;
    window.clearTimeout(this._playbackTimer);
    this._playbackTimer = null;
  }

  async _advanceTimelinePlayback() {
    if (!this._playingTimeline) return;

    const values = this._timeControlValues();
    if (values.length < 2) {
      this._stopTimelinePlayback();
      this._syncLeafletTimeControl(this._leaflet || window.L);
      return;
    }

    const currentIndex = this._timeControlIndex(values);
    const nextIndex = currentIndex >= values.length - 1 ? 0 : currentIndex + 1;
    await this._selectTimelineControlValue(nextIndex, values);
    if (!this._playingTimeline) return;
    this._syncLeafletTimeControl(this._leaflet || window.L);
    if (nextIndex >= values.length - 1) {
      this._stopTimelinePlayback();
      this._syncLeafletTimeControl(this._leaflet || window.L);
      return;
    }
    this._playbackTimer = window.setTimeout(
      () => this._advanceTimelinePlayback(),
      this._timelinePlaybackIntervalMs(),
    );
  }

  async _selectTimelineControlValue(index, values = this._timeControlValues()) {
    const selected = values[index] || "";
    this._followLatestTime = selected === LIVE_TIME_VALUE;
    if (this._followLatestTime) {
      this._syncGlobalTime();
    } else {
      this._globalTime = selected;
    }

    const label = this._formatTimeFrameLabel(selected, values);
    this.querySelector(".global-time-label output")?.replaceChildren(label);
    this._leafletTimeControlContainer
      ?.querySelector(".map-layer-time-label output")
      ?.replaceChildren(label);
    await this._refreshVisibleTemplates({ timeOnly: true });
  }

  _timelinePlaybackIntervalMs() {
    const configured = Number(this._config.playback_interval_ms);
    if (Number.isFinite(configured) && configured > 0) {
      return Math.max(250, configured);
    }
    return DEFAULT_PLAYBACK_INTERVAL_MS;
  }

  _ensurePane(map, name, zIndex, pointerEvents) {
    const pane = map.getPane(name) || map.createPane(name);
    pane.style.zIndex = String(zIndex);
    pane.style.pointerEvents = pointerEvents;
    return pane;
  }

  _overlayPaneName(key) {
    return `map-layer-overlay-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  }

  _configuredLayers() {
    if (Array.isArray(this._config.layers)) return this._config.layers;
    if (Array.isArray(this._config.overlays)) return this._config.overlays;
    return [];
  }

  _configuredLayer(layer) {
    const key = this._layerKey(layer);
    return this._configuredLayers().find(
      (item) => this._layerKey(item) === key || item.key === key
    );
  }

  _configuredLayerBounds(layer) {
    const configured = this._configuredLayer(layer);
    return this._normalizeBounds(configured?.bounds);
  }

  _layerZIndex(layer) {
    const configured = this._configuredLayer(layer);
    const configuredZIndex = configured?.z_index ?? configured?.zIndex;
    const zIndex = Number(configuredZIndex);
    if (Number.isFinite(zIndex)) return zIndex;

    return this._layerSourceIndex(layer);
  }

  _layerPaneZIndex(layer) {
    const orderedIndex = this._orderedLayerKeys().indexOf(this._layerKey(layer));
    return 300 + Math.max(0, orderedIndex) * 10;
  }

  _orderedLayerKeys() {
    return [...(this._layers || [])]
      .sort((left, right) => {
        const leftZ = this._layerZIndex(left);
        const rightZ = this._layerZIndex(right);
        if (leftZ !== rightZ) return leftZ - rightZ;
        return this._layerSourceIndex(left) - this._layerSourceIndex(right);
      })
      .map((layer) => this._layerKey(layer));
  }

  _layerSourceIndex(layer) {
    const key = this._layerKey(layer);
    const index = (this._layers || []).findIndex((item) => this._layerKey(item) === key);
    return index >= 0 ? index : 0;
  }

  _markers() {
    const configuredMarkers = Array.isArray(this._config?.markers) ? this._config.markers : [];
    return [
      ...configuredMarkers.map((marker) => this._normalizeMarker(marker)),
      ...this._entityMarkers(),
    ]
      .filter(Boolean);
  }

  _entityMarkers() {
    const entityConfigs = this._entityMarkerConfigs();
    if (!entityConfigs.length || !this._hass?.states) return [];

    return entityConfigs
      .map((config) => this._normalizeEntityMarker(config))
      .filter(Boolean);
  }

  _entityMarkerConfigs() {
    const entities = this._config?.entities;
    if (entities === true) {
      return Object.keys(this._hass?.states || {}).map((entityId) => ({ entity: entityId }));
    }
    if (!Array.isArray(entities)) return [];

    return entities
      .map((entity) => {
        if (typeof entity === "string") return { entity };
        if (entity && typeof entity === "object") return entity;
        return null;
      })
      .filter(Boolean);
  }

  _normalizeEntityMarker(config) {
    const entityId = config.entity || config.entity_id;
    const state = entityId ? this._hass?.states?.[entityId] : null;
    if (!state) return null;

    const attributes = state.attributes || {};
    const lat = Number(config.lat ?? config.latitude ?? attributes.latitude);
    const lon = Number(config.lon ?? config.lng ?? config.longitude ?? attributes.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const display = this._entityMarkerDisplay(config, state);

    return {
      entityId,
      position: [
        Math.max(-85.05112878, Math.min(85.05112878, lat)),
        Math.max(-180, Math.min(180, lon)),
      ],
      color: config.color || "var(--primary-color, #03a9f4)",
      fillColor: config.fill_color || config.fillColor || config.color || "var(--primary-color, #03a9f4)",
      fillOpacity: this._normalizeMarkerOpacity(config.fill_opacity ?? config.fillOpacity ?? 0.5),
      html: display.html,
      className: config.class_name || config.className || "map-layer-entity-marker",
      popup: config.popup || display.popup,
      radius: this._normalizeMarkerRadius(config.radius ?? this._entityMarkerRadius(attributes)),
      tooltip: config.tooltip || display.tooltip,
      weight: this._normalizeMarkerWeight(config.weight),
    };
  }

  _entityMarkerDisplay(config, state) {
    const attributes = state.attributes || {};
    const name = config.name || attributes.display_name || attributes.station_name || attributes.friendly_name || state.entity_id;
    const condition = this._humanizeState(config.condition || attributes.condition || state.state);
    const temperature = this._entityTemperatureLabel(config, state);
    const wind = this._entityWindLabel(config, state);
    const age = attributes.last_update || attributes.observation_time || attributes.datetime || "";
    const icon = config.icon || this._weatherIcon(condition);
    const details = [condition, wind].filter(Boolean).join(" · ");
    const html = `
      <div class="map-layer-entity-label">
        <div class="map-layer-entity-name">${this._escape(name)}</div>
        <div class="map-layer-entity-weather">
          <span class="map-layer-entity-icon">${this._escape(icon)}</span>
          ${temperature ? `<span class="map-layer-entity-temp">${this._escape(temperature)}</span>` : ""}
        </div>
      </div>
    `;
    const popup = [
      name,
      temperature,
      details,
      age ? `Updated ${age}` : "",
      attributes.raw_metar || "",
    ].filter(Boolean).join("\n");

    return {
      html,
      popup,
      tooltip: [name, temperature].filter(Boolean).join(" "),
    };
  }

  _entityTemperatureLabel(config, state) {
    const attributes = state.attributes || {};
    const configured = config.temperature_entity || config.temperature;
    if (typeof configured === "string" && this._hass?.states?.[configured]) {
      return this._stateValueLabel(this._hass.states[configured]);
    }

    const value = attributes.temperature ?? attributes.temp;
    if (value !== undefined && value !== null) {
      const unit = attributes.temperature_unit || attributes.unit_of_measurement || "°C";
      return `${this._formatNumber(value, 1)}${unit}`;
    }

    if (state.entity_id?.startsWith("sensor.") && this._looksLikeTemperatureSensor(state)) {
      return this._stateValueLabel(state);
    }
    return "";
  }

  _entityWindLabel(config, state) {
    const attributes = state.attributes || {};
    const speedEntity = config.wind_speed_entity || config.wind_speed;
    const directionEntity = config.wind_direction_entity || config.wind_direction;
    const speedState = typeof speedEntity === "string" ? this._hass?.states?.[speedEntity] : null;
    const directionState = typeof directionEntity === "string" ? this._hass?.states?.[directionEntity] : null;
    const speed = speedState ? this._stateValueLabel(speedState) : this._attributeValueLabel(attributes, "wind_speed", "wind_speed_unit");
    const direction = directionState ? this._stateBareValue(directionState) : (attributes.wind_bearing ?? attributes.wind_direction ?? "");
    if (!speed && !direction) return "";
    return [this._windDirectionLabel(direction), speed].filter(Boolean).join(" ");
  }

  _stateValueLabel(state) {
    const value = this._stateBareValue(state);
    if (!value) return "";
    return `${value}${state.attributes?.unit_of_measurement || ""}`;
  }

  _stateBareValue(state) {
    if (!state || ["unknown", "unavailable"].includes(state.state)) return "";
    return this._formatNumber(state.state, 1);
  }

  _attributeValueLabel(attributes, valueKey, unitKey) {
    const value = attributes[valueKey];
    if (value === undefined || value === null || value === "") return "";
    return `${this._formatNumber(value, 1)}${attributes[unitKey] || ""}`;
  }

  _formatNumber(value, digits) {
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value);
    return number.toFixed(digits).replace(/\.0$/, "");
  }

  _windDirectionLabel(value) {
    const degrees = Number(value);
    if (!Number.isFinite(degrees)) return value ? String(value) : "";
    const labels = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return labels[Math.round(((degrees % 360) / 22.5)) % labels.length];
  }

  _humanizeState(value) {
    if (!value || ["unknown", "unavailable"].includes(value)) return "";
    return String(value).replace(/_/g, " ").replace(/-/g, " ");
  }

  _weatherIcon(condition) {
    const value = String(condition || "").toLowerCase();
    if (/thunder|storm/.test(value)) return "⛈";
    if (/snow|sleet|ice|freez/.test(value)) return "❄";
    if (/rain|drizzle|shower/.test(value)) return "☔";
    if (/fog|mist|haze|smoke/.test(value)) return "≋";
    if (/cloud|overcast|broken/.test(value)) return "☁";
    if (/partly|few|scattered/.test(value)) return "⛅";
    if (/clear|sun|cavok/.test(value)) return "☀";
    return "◌";
  }

  _entityStationCode(entityId) {
    const parts = String(entityId || "").split(".");
    return (parts[1] || "").split("_").find((part) => /^[a-z]{4}$/i.test(part))?.toUpperCase() || "";
  }

  _looksLikeTemperatureSensor(state) {
    const attributes = state.attributes || {};
    return attributes.device_class === "temperature" || /temperature|temp/i.test(attributes.friendly_name || state.entity_id || "");
  }

  _entityMarkerRadius(attributes) {
    const accuracy = Number(attributes.gps_accuracy);
    if (!Number.isFinite(accuracy)) return 7;
    if (accuracy <= 25) return 8;
    if (accuracy <= 100) return 7;
    return 6;
  }

  _normalizeMarker(marker) {
    const position = marker.position || marker.latlng || marker.coordinates;
    const lat = Array.isArray(position) ? Number(position[0]) : Number(marker.lat);
    const lon = Array.isArray(position)
      ? Number(position[1])
      : Number(marker.lon ?? marker.lng);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    return {
      position: [
        Math.max(-85.05112878, Math.min(85.05112878, lat)),
        Math.max(-180, Math.min(180, lon)),
      ],
      color: marker.color || "var(--primary-color, #03a9f4)",
      fillColor: marker.fill_color || marker.fillColor || marker.color || "var(--primary-color, #03a9f4)",
      fillOpacity: this._normalizeMarkerOpacity(marker.fill_opacity ?? marker.fillOpacity ?? 0.35),
      popup: marker.popup || marker.title || "",
      radius: this._normalizeMarkerRadius(marker.radius),
      tooltip: marker.tooltip || "",
      weight: this._normalizeMarkerWeight(marker.weight),
    };
  }

  _normalizeBounds(value) {
    if (!value) return null;

    let south;
    let west;
    let north;
    let east;

    if (Array.isArray(value)) {
      if (!Array.isArray(value[0]) || !Array.isArray(value[1])) return null;
      south = Number(value[0][0]);
      west = Number(value[0][1]);
      north = Number(value[1][0]);
      east = Number(value[1][1]);
    } else if (typeof value === "object") {
      south = Number(value.south);
      west = Number(value.west);
      north = Number(value.north);
      east = Number(value.east);
    } else {
      return null;
    }

    if (![south, west, north, east].every(Number.isFinite)) return null;
    if (south > north || west > east) return null;

    return [
      [
        Math.max(-85.05112878, Math.min(85.05112878, south)),
        Math.max(-180, Math.min(180, west)),
      ],
      [
        Math.max(-85.05112878, Math.min(85.05112878, north)),
        Math.max(-180, Math.min(180, east)),
      ],
    ];
  }

  _tileTemplateUrl(template) {
    if (typeof template === "string") return template;
    return template?.url_template || "";
  }

  _boundsSignature(bounds) {
    return bounds ? JSON.stringify(bounds) : "";
  }

  _normalizeMarkerOpacity(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 0.35;
    return Math.max(0, Math.min(1, numeric));
  }

  _normalizeMarkerRadius(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 7;
    return Math.max(2, Math.min(30, numeric));
  }

  _normalizeMarkerWeight(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 2;
    return Math.max(1, Math.min(8, numeric));
  }

  _textContent(value) {
    const content = document.createElement("span");
    content.textContent = String(value);
    return content;
  }

  async _loadLeaflet() {
    this._ensureLeafletCss();
    if (window.L) return window.L;
    if (!leafletLoadPromise) {
      leafletLoadPromise = new Promise((resolve, reject) => {
        const existing = document.querySelector("script[data-map-layer-leaflet]");
        if (existing) {
          existing.addEventListener("load", () => resolve(window.L));
          existing.addEventListener("error", () => reject(new Error("Unable to load Leaflet")));
          return;
        }

        const script = document.createElement("script");
        script.src = `${LEAFLET_BASE_PATH}/leaflet.js`;
        script.async = true;
        script.dataset.mapLayerLeaflet = "true";
        script.onload = () => (window.L ? resolve(window.L) : reject(new Error("Leaflet did not initialize")));
        script.onerror = () => reject(new Error("Unable to load Leaflet"));
        document.head.appendChild(script);
      });
    }
    return leafletLoadPromise;
  }

  _ensureLeafletCss() {
    const href = `${LEAFLET_BASE_PATH}/leaflet.css`;
    const root = this.getRootNode?.();

    if (root && root !== document && !root.querySelector("link[data-map-layer-leaflet-css]")) {
      root.prepend(this._leafletCssLink(href));
    }

    if (!document.querySelector("link[data-map-layer-leaflet-css]")) {
      document.head.appendChild(this._leafletCssLink(href));
    }
  }

  _leafletCssLink(href) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.mapLayerLeafletCss = "true";
    return link;
  }

  _stateFor(layer) {
    const key = this._layerKey(layer);
    if (!this._layerState.has(key)) {
      this._layerState.set(key, {
        visible: false,
        opacity: DEFAULT_LAYER_OPACITY,
      });
    }
    return this._layerState.get(key);
  }

  _globalTimelineValues() {
    const values = new Set();
    (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .forEach((layer) => {
        (layer.dimensions?.time?.values || []).forEach((value) => values.add(value));
      });
    return [...values].sort();
  }

  _timeControlValues(values = this._globalTimelineValues()) {
    if (!values.length) return [];
    const latest = this._latestTimelineValue(values);
    return [...values.filter((value) => value !== latest), LIVE_TIME_VALUE];
  }

  _timeControlIndex(values = this._timeControlValues()) {
    if (!values.length) return 0;
    if (this._followLatestTime) return values.length - 1;
    return Math.max(0, values.indexOf(this._globalTime));
  }

  _syncGlobalTime() {
    const values = this._globalTimelineValues();
    if (!values.length) {
      this._globalTime = "";
      return;
    }
    if (!this._globalTime || this._followLatestTime) {
      this._globalTime = this._latestTimelineValue(values);
    }
    if (!values.includes(this._globalTime)) {
      this._globalTime = this._nearestTime(values, this._globalTime);
    }
  }

  _resolveLayerTime(layer) {
    const values = layer.dimensions?.time?.values || [];
    if (!values.length) return "";
    if (this._followLatestTime) {
      return layer.dimensions?.time?.default || this._latestTimelineValue(values);
    }
    if (values.includes(this._globalTime)) return this._globalTime;
    return this._nearestTime(values, this._globalTime || layer.dimensions.time.default);
  }

  _nearestTime(values, target) {
    if (!values.length) return "";
    if (!target) return values[0];

    const sorted = [...values].sort();
    let nearest = sorted[0];
    sorted.forEach((value) => {
      if (value <= target) nearest = value;
    });
    return nearest;
  }

  _latestTimelineValue(values = this._globalTimelineValues()) {
    if (!values.length) return "";
    const defaults = (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .map((layer) => layer.dimensions?.time?.default)
      .filter(Boolean);
    const sorted = [...defaults, ...values].sort();
    return sorted[sorted.length - 1] || values[values.length - 1];
  }

  _formatTimeFrameLabel(value, values = this._globalTimelineValues()) {
    if (!value) return "";
    if (value === LIVE_TIME_VALUE) return "Live";
    const timelineValues = values.filter((item) => item !== LIVE_TIME_VALUE);
    const sorted = timelineValues.length ? [...timelineValues].sort() : [value];
    const latest = this._latestTimelineValue(sorted);
    if (value === latest) return this._followLatestTime ? "Live" : "Most recent";

    const latestTime = Date.parse(latest);
    const frameTime = Date.parse(value);
    if (Number.isNaN(latestTime) || Number.isNaN(frameTime)) return value;

    const minutes = Math.max(0, Math.round((latestTime - frameTime) / 60_000));
    if (minutes < 1) return "Now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes > RELATIVE_TIME_LABEL_MAX_MINUTES) {
      return this._formatAbsoluteTimeFrameLabel(value);
    }

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return remainingMinutes ? `${hours}h ${remainingMinutes}m ago` : `${hours}h ago`;
  }

  _formatAbsoluteTimeFrameLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;

    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  _layerKey(layer) {
    return `${layer.provider_id}/${layer.layer_id}`;
  }

  _center() {
    return this._normalizeCenter(this._viewCenter || this._config.center);
  }

  _normalizeCenter(value) {
    const center = Array.isArray(value) ? value : DEFAULT_CENTER;
    const lat = Number(center[0]);
    const lon = Number(center[1]);
    return [
      Number.isFinite(lat) ? Math.max(-85.05112878, Math.min(85.05112878, lat)) : 0,
      Number.isFinite(lon) ? Math.max(-180, Math.min(180, lon)) : 0,
    ];
  }

  _zoom() {
    return this._clampZoom(Number(this._viewZoom ?? this._config.zoom ?? DEFAULT_ZOOM));
  }

  _clampZoom(value) {
    const zoom = Number.isFinite(value) ? Math.round(value) : DEFAULT_ZOOM;
    return Math.max(0, Math.min(this._maxZoom(), zoom));
  }

  _maxZoom() {
    const sourceZooms = [];
    const base = this._baseLayer();
    const baseMaxZoom = Number(base.max_zoom ?? base.maxZoom);
    if (base.url_template && Number.isFinite(baseMaxZoom)) {
      sourceZooms.push(baseMaxZoom);
    } else if (base.url_template) {
      sourceZooms.push(19);
    }

    (this._layers || [])
      .filter((layer) => this._stateFor(layer).visible)
      .forEach((layer) => {
        const maxZoom = Number(layer.max_zoom);
        if (Number.isFinite(maxZoom)) sourceZooms.push(maxZoom);
      });

    if (!sourceZooms.length) return 19;
    return Math.max(0, Math.min(19, Math.max(...sourceZooms)));
  }

  _applyMapZoomLimits() {
    if (!this._map) return;

    const maxZoom = this._maxZoom();
    this._map.setMaxZoom(maxZoom);
    if (this._map.getZoom() > maxZoom) {
      this._map.setZoom(maxZoom, { animate: false });
    }
  }

  _mapHeight() {
    const height = Number(this._config.map_height ?? DEFAULT_MAP_HEIGHT);
    return Math.max(320, Math.min(1200, Number.isFinite(height) ? Math.round(height) : DEFAULT_MAP_HEIGHT));
  }

  _baseLayer() {
    const base = this._config.base_layer === false ? {} : this._config.base_layer || {};
    return {
      ...DEFAULT_BASE_LAYER,
      ...base,
      opacity: this._normalizeOpacity(base.opacity ?? DEFAULT_BASE_LAYER.opacity),
    };
  }

  _normalizeOpacity(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return DEFAULT_LAYER_OPACITY;
    return Math.max(0, Math.min(1, numeric));
  }

  _styles() {
    return `
      <style>
        :host {
          display: block;
          height: 100%;
          min-height: ${this._escape(this._mapHeight())}px;
          overflow: hidden;
        }
        .map-section {
          display: block;
          height: 100%;
          min-height: inherit;
        }
        .map {
          border: 0;
          border-radius: 0;
        }
        .map-shell {
          height: 100%;
          min-height: inherit;
          overflow: hidden;
          background: transparent;
        }
        .map-shell:fullscreen {
          display: grid;
          grid-template-rows: 1fr auto;
          width: 100vw;
          height: 100vh;
          border: 0;
          border-radius: 0;
          background: var(--card-background-color, #fff);
        }
        .map-shell:fullscreen .map {
          height: 100% !important;
          border: 0;
          border-radius: 0;
        }
        .map {
          position: relative;
          height: 100%;
          min-height: inherit;
          overflow: hidden;
          background: var(--secondary-background-color, #f3f3f3);
        }
        .leaflet-map {
          position: absolute;
          inset: 0;
        }
        .leaflet-map,
        .leaflet-map.leaflet-container {
          z-index: 1;
          background: transparent;
        }
        .leaflet-map .leaflet-pane,
        .leaflet-map .leaflet-tile,
        .leaflet-map .leaflet-marker-icon,
        .leaflet-map .leaflet-marker-shadow,
        .leaflet-map .leaflet-tile-container,
        .leaflet-map .leaflet-pane > svg,
        .leaflet-map .leaflet-pane > canvas,
        .leaflet-map .leaflet-zoom-box,
        .leaflet-map .leaflet-image-layer,
        .leaflet-map .leaflet-layer {
          position: absolute;
          left: 0;
          top: 0;
        }
        .leaflet-map.leaflet-container {
          overflow: hidden;
        }
        .leaflet-map .leaflet-marker-icon,
        .leaflet-map .leaflet-marker-shadow {
          display: block;
        }
        .leaflet-map .leaflet-overlay-pane svg {
          max-width: none !important;
          max-height: none !important;
        }
        .leaflet-map .leaflet-marker-pane img,
        .leaflet-map .leaflet-shadow-pane img,
        .leaflet-map .leaflet-tile-pane img,
        .leaflet-map img.leaflet-image-layer,
        .leaflet-map .leaflet-tile {
          max-width: none !important;
          max-height: none !important;
          width: auto;
          padding: 0;
        }
        .leaflet-map .leaflet-tile {
          border: 0;
          filter: inherit;
          visibility: hidden;
        }
        .leaflet-map .leaflet-tile-loaded {
          visibility: inherit;
        }
        .leaflet-map .leaflet-pane {
          z-index: 400;
        }
        .leaflet-map .leaflet-tile-pane {
          z-index: 200;
        }
        .leaflet-map .leaflet-overlay-pane {
          z-index: 400;
        }
        .leaflet-map .leaflet-shadow-pane {
          z-index: 500;
        }
        .leaflet-map .leaflet-marker-pane {
          z-index: 600;
        }
        .leaflet-map .leaflet-tooltip-pane {
          z-index: 650;
        }
        .leaflet-map .leaflet-popup-pane {
          z-index: 700;
        }
        .map-layer-entity-marker {
          background: transparent;
          border: 0;
          cursor: pointer;
          outline: 0;
        }
        .map-layer-entity-marker:hover,
        .map-layer-entity-marker:focus,
        .map-layer-entity-marker.leaflet-interactive:hover {
          filter: none;
          opacity: 1;
          outline: 0;
          transform: none;
        }
        .map-layer-entity-label {
          display: grid;
          gap: 2px;
          min-width: 72px;
          transform: translate(-50%, -100%);
          border-radius: 6px;
          background: rgba(18, 18, 18, 0.68);
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
          color: #fff;
          padding: 5px 7px;
          text-align: center;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
          white-space: nowrap;
        }
        .map-layer-entity-marker:hover .map-layer-entity-label,
        .map-layer-entity-marker:focus .map-layer-entity-label {
          background: rgba(18, 18, 18, 0.68);
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
          transform: translate(-50%, -100%);
        }
        .map-layer-entity-name {
          max-width: 140px;
          overflow: hidden;
          text-overflow: ellipsis;
          font-size: 12px;
          font-weight: 700;
          line-height: 1.15;
        }
        .map-layer-entity-weather {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          font-size: 12px;
          line-height: 1.1;
        }
        .map-layer-entity-icon {
          color: #ffc400;
          font-size: 15px;
          line-height: 1;
        }
        .map-layer-entity-temp {
          font-weight: 600;
        }
        .leaflet-map .leaflet-map-pane canvas {
          z-index: 100;
        }
        .leaflet-map .leaflet-map-pane svg {
          z-index: 200;
        }
        .map-status {
          position: absolute;
          left: 52px;
          z-index: 500;
          border-radius: 8px;
          background: rgba(0, 0, 0, 0.64);
          color: #fff;
          font-size: 12px;
          line-height: 1;
          padding: 7px 9px;
          pointer-events: none;
        }
        .map-status {
          top: 10px;
        }
        .fullscreen-button {
          position: absolute;
          right: 10px;
          bottom: 34px;
          z-index: 500;
          width: 34px;
          height: 34px;
          border: 1px solid var(--divider-color, #d0d0d0);
          border-radius: 4px;
          background: var(--card-background-color, #fff);
          color: var(--primary-text-color, #212121);
          font-size: 18px;
          line-height: 1;
          cursor: pointer;
        }
        .fullscreen-button:hover {
          background: var(--secondary-background-color, #f3f3f3);
        }
        .map-layer-time-control {
          width: min(360px, calc(100vw - 48px));
          border: 1px solid var(--divider-color, #d0d0d0);
          border-radius: 4px;
          background: var(--card-background-color, #fff);
          box-shadow: 0 1px 5px rgba(0, 0, 0, 0.35);
          color: var(--primary-text-color, #212121);
          padding: 8px 10px;
        }
        .map-layer-time-label {
          display: grid;
          grid-template-columns: auto auto minmax(120px, 1fr) auto;
          gap: 8px;
          align-items: center;
          color: var(--primary-text-color, #212121);
          font-size: 12px;
          line-height: 1.2;
          margin: 0;
        }
        .map-layer-time-label input {
          min-width: 0;
          width: 100%;
        }
        .map-layer-time-play-button,
        .time-play-button {
          min-width: 52px;
          height: 28px;
          border: 1px solid var(--divider-color, #d0d0d0);
          border-radius: 4px;
          background: var(--secondary-background-color, #f3f3f3);
          color: var(--primary-text-color, #212121);
          cursor: pointer;
          font: inherit;
          line-height: 1;
        }
        .map-layer-time-play-button:hover,
        .time-play-button:hover {
          background: var(--card-background-color, #fff);
        }
        .map-layer-time-label output {
          max-width: 150px;
          color: var(--secondary-text-color, #727272);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .layer-panel {
          display: grid;
          gap: 8px;
        }
        .layer {
          padding: 10px 12px;
        }
        .layer.active {
          border-color: var(--primary-color, #03a9f4);
        }
        .layer-heading {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .toggle-label {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
          color: var(--primary-text-color, #212121);
          font-weight: 600;
          line-height: 1.3;
        }
        .toggle-label span {
          overflow-wrap: anywhere;
        }
        .opacity-value {
          color: var(--secondary-text-color, #727272);
          font-size: 12px;
          white-space: nowrap;
        }
        label {
          color: var(--secondary-text-color, #727272);
          font-size: 12px;
        }
        .opacity-label,
        .global-time-label {
          display: grid;
          grid-template-columns: minmax(70px, 110px) minmax(120px, 1fr);
          gap: 8px;
          align-items: center;
          margin-top: 10px;
        }
        .global-time-label {
          grid-template-columns: minmax(70px, 110px) auto minmax(120px, 1fr) auto;
          margin-top: 0;
        }
        .global-time-label output {
          grid-column: 4;
        }
        input[type="range"] {
          width: 100%;
          min-width: 0;
          box-sizing: border-box;
        }
        output {
          color: var(--primary-text-color, #212121);
          font-size: 12px;
          overflow-wrap: anywhere;
        }
        .meta,
        .muted {
          color: var(--secondary-text-color, #727272);
          font-size: 12px;
          line-height: 1.4;
          margin-top: 4px;
          overflow-wrap: anywhere;
        }
        .error {
          color: var(--error-color, #db4437);
          overflow-wrap: anywhere;
        }
        @media (max-width: 560px) {
          .opacity-label,
          .global-time-label {
            grid-template-columns: 1fr;
          }
          .global-time-label output {
            grid-column: auto;
          }
        }
      </style>
    `;
  }

  _escape(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
}

function registerOrPatchCardElement(name, klass) {
  const existing = customElements.get(name);
  if (!existing) {
    customElements.define(name, klass);
    return;
  }

  for (const propertyName of Object.getOwnPropertyNames(klass.prototype)) {
    if (propertyName === "constructor") continue;
    Object.defineProperty(
      existing.prototype,
      propertyName,
      Object.getOwnPropertyDescriptor(klass.prototype, propertyName)
    );
  }

  document.querySelectorAll(name).forEach((element) => {
    if (element._config) {
      element.setConfig(element._config);
    }
    if (element._hass) {
      element.hass = element._hass;
    }
  });
}

class MapLayerCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = { ...(config || {}) };
    this._render();
    this._loadLayers();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
    this._loadLayers();
  }

  async _loadLayers() {
    if (!this._hass || this._loadingLayers || this._layers) return;
    this._loadingLayers = true;
    try {
      const result = await this._hass.callWS({ type: "map_layer/list_layers" });
      this._layers = result.layers || [];
      this._layerError = "";
    } catch (err) {
      this._layers = [];
      this._layerError = err?.message || String(err);
    } finally {
      this._loadingLayers = false;
      this._render();
    }
  }

  _render() {
    if (!this._config) return;
    this.innerHTML = `
      ${this._styles()}
      <div class="editor">
        <label>
          <span>Title</span>
          <input class="config-title" type="text" value="${this._escape(this._config.title || "")}">
        </label>
        <div class="grid">
          <label>
            <span>Center latitude</span>
            <input class="config-center-lat" type="number" step="0.000001" value="${this._escape(this._centerValue(0))}">
          </label>
          <label>
            <span>Center longitude</span>
            <input class="config-center-lon" type="number" step="0.000001" value="${this._escape(this._centerValue(1))}">
          </label>
          <label>
            <span>Zoom</span>
            <input class="config-zoom" type="number" min="0" max="22" step="1" value="${this._escape(this._config.zoom ?? "")}">
          </label>
          <label>
            <span>Height</span>
            <input class="config-height" type="number" min="160" step="20" value="${this._escape(this._config.height ?? "")}">
          </label>
        </div>
        <details open>
          <summary>Layers</summary>
          ${this._renderLayers()}
        </details>
        <details open>
          <summary>Entities</summary>
          <div class="entity-list">${this._renderEntities()}</div>
          <button class="add-entity" type="button">Add entity</button>
        </details>
        <details>
          <summary>Timeline</summary>
          <div class="grid">
            <label>
              <span>Playback interval (ms)</span>
              <input class="config-playback" type="number" min="250" step="50" value="${this._escape(this._config.playback_interval_ms ?? "")}">
            </label>
            <label>
              <span>Preload frames</span>
              <input class="config-preload" type="number" min="0" max="12" step="1" value="${this._escape(this._config.preload_frames ?? "")}">
            </label>
          </div>
        </details>
      </div>
    `;
    this._attachListeners();
  }

  _renderLayers() {
    if (this._layerError) {
      return `<div class="error">${this._escape(this._layerError)}</div>`;
    }
    if (!this._layers) {
      return `<div class="muted">Loading layers...</div>`;
    }
    if (!this._layers.length) {
      return `<div class="muted">No registered layers found.</div>`;
    }
    const visible = new Set(Array.isArray(this._config.visible_layers) ? this._config.visible_layers : []);
    return `
      <div class="layer-list">
        ${this._layers.map((layer, index) => {
          const key = `${layer.provider_id}/${layer.layer_id}`;
          const checked = visible.size ? visible.has(key) : index === 0;
          return `
            <label class="check-row">
              <input class="layer-toggle" type="checkbox" data-layer-key="${this._escape(key)}" ${checked ? "checked" : ""}>
              <span>
                <strong>${this._escape(layer.title || key)}</strong>
                <small>${this._escape(key)}</small>
              </span>
            </label>
          `;
        }).join("")}
      </div>
    `;
  }

  _renderEntities() {
    const entities = this._entityConfigs();
    if (!entities.length) {
      return `<div class="muted">No entity markers configured.</div>`;
    }
    return entities.map((entity, index) => `
      <div class="entity-row" data-index="${this._escape(index)}">
        <label>
          <span>Entity</span>
          <ha-entity-picker
            class="entity-id"
            value="${this._escape(entity.entity || entity.entity_id || "")}"
            allow-custom-entity
          ></ha-entity-picker>
        </label>
        <label>
          <span>Name</span>
          <input class="entity-name" type="text" value="${this._escape(entity.name || "")}">
        </label>
        <label>
          <span>Lat</span>
          <input class="entity-lat" type="number" step="0.000001" value="${this._escape(entity.lat ?? entity.latitude ?? "")}">
        </label>
        <label>
          <span>Lon</span>
          <input class="entity-lon" type="number" step="0.000001" value="${this._escape(entity.lon ?? entity.lng ?? entity.longitude ?? "")}">
        </label>
        <button class="remove-entity" type="button" title="Remove entity">Remove</button>
      </div>
    `).join("");
  }

  _attachListeners() {
    this.querySelector(".config-title")?.addEventListener("input", (event) => {
      this._updateConfig({ title: event.target.value || undefined });
    });
    this.querySelector(".config-center-lat")?.addEventListener("input", () => this._updateCenter());
    this.querySelector(".config-center-lon")?.addEventListener("input", () => this._updateCenter());
    this.querySelector(".config-zoom")?.addEventListener("input", (event) => {
      this._updateNumber("zoom", event.target.value);
    });
    this.querySelector(".config-height")?.addEventListener("input", (event) => {
      this._updateNumber("height", event.target.value);
    });
    this.querySelector(".config-playback")?.addEventListener("input", (event) => {
      this._updateNumber("playback_interval_ms", event.target.value);
    });
    this.querySelector(".config-preload")?.addEventListener("input", (event) => {
      this._updateNumber("preload_frames", event.target.value);
    });
    this.querySelectorAll(".layer-toggle").forEach((toggle) => {
      toggle.addEventListener("change", () => this._updateVisibleLayers());
    });
    this.querySelector(".add-entity")?.addEventListener("click", () => {
      const entities = this._entityConfigs();
      entities.push({ entity: this._firstWeatherEntity() || "" });
      this._updateConfig({ entities });
      this._render();
    });
    this.querySelectorAll(".entity-row").forEach((row) => {
      const picker = row.querySelector("ha-entity-picker.entity-id");
      if (picker) {
        picker.hass = this._hass;
        picker.value = picker.getAttribute("value") || "";
        picker.addEventListener("value-changed", () => this._updateEntitiesFromRows());
      }
      row.querySelectorAll("input").forEach((input) => {
        input.addEventListener("input", () => this._updateEntitiesFromRows());
      });
      row.querySelector(".remove-entity")?.addEventListener("click", () => {
        const index = Number(row.dataset.index);
        const entities = this._entityConfigs().filter((_item, itemIndex) => itemIndex !== index);
        this._updateConfig({ entities: entities.length ? entities : undefined });
        this._render();
      });
    });
  }

  _updateVisibleLayers() {
    const selected = [...this.querySelectorAll(".layer-toggle")]
      .filter((toggle) => toggle.checked)
      .map((toggle) => toggle.dataset.layerKey)
      .filter(Boolean);
    this._updateConfig({ visible_layers: selected.length ? selected : undefined });
  }

  _updateEntitiesFromRows() {
    const entities = [...this.querySelectorAll(".entity-row")]
      .map((row) => {
        const entity = row.querySelector(".entity-id")?.value?.trim();
        if (!entity) return null;
        const name = row.querySelector(".entity-name")?.value.trim();
        const lat = row.querySelector(".entity-lat")?.value;
        const lon = row.querySelector(".entity-lon")?.value;
        return {
          entity,
          ...(name ? { name } : {}),
          ...(lat !== "" ? { lat: Number(lat) } : {}),
          ...(lon !== "" ? { lon: Number(lon) } : {}),
        };
      })
      .filter(Boolean);
    this._updateConfig({ entities: entities.length ? entities : undefined });
  }

  _updateCenter() {
    const lat = Number(this.querySelector(".config-center-lat")?.value);
    const lon = Number(this.querySelector(".config-center-lon")?.value);
    this._updateConfig({
      center: Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : undefined,
    });
  }

  _updateNumber(key, value) {
    const number = Number(value);
    this._updateConfig({ [key]: value === "" || !Number.isFinite(number) ? undefined : number });
  }

  _updateConfig(changes) {
    const next = { ...this._config, ...changes };
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined || (Array.isArray(value) && !value.length)) {
        delete next[key];
      }
    }
    next.type = next.type || "custom:map-layer-card";
    this._config = next;
    this.dispatchEvent(new CustomEvent("config-changed", {
      detail: { config: next },
      bubbles: true,
      composed: true,
    }));
  }

  _entityConfigs() {
    const entities = this._config?.entities;
    if (!Array.isArray(entities)) return [];
    return entities
      .map((entity) => typeof entity === "string" ? { entity } : { ...(entity || {}) })
      .filter((entity) => entity.entity || entity.entity_id);
  }

  _firstWeatherEntity() {
    return Object.keys(this._hass?.states || {}).find((entityId) => entityId.startsWith("weather."))
      || Object.keys(this._hass?.states || {}).find((entityId) => entityId.includes("metar"));
  }

  _centerValue(index) {
    return Array.isArray(this._config.center) ? this._config.center[index] ?? "" : "";
  }

  _styles() {
    return `
      <style>
        .editor {
          display: grid;
          gap: 16px;
          padding: 4px 0;
        }
        label {
          display: grid;
          gap: 4px;
          color: var(--secondary-text-color, #727272);
          font-size: 12px;
        }
        input {
          box-sizing: border-box;
          width: 100%;
          min-height: 36px;
          border: 1px solid var(--divider-color, #d0d0d0);
          border-radius: 4px;
          background: var(--card-background-color, #fff);
          color: var(--primary-text-color, #212121);
          padding: 6px 8px;
          font: inherit;
        }
        summary {
          cursor: pointer;
          color: var(--primary-text-color, #212121);
          font-weight: 600;
          margin-bottom: 8px;
        }
        button {
          min-height: 34px;
          border: 1px solid var(--divider-color, #d0d0d0);
          border-radius: 4px;
          background: var(--secondary-background-color, #f3f3f3);
          color: var(--primary-text-color, #212121);
          cursor: pointer;
          font: inherit;
          padding: 6px 10px;
        }
        .grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
        }
        .layer-list,
        .entity-list {
          display: grid;
          gap: 8px;
        }
        .check-row {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr);
          align-items: center;
          gap: 8px;
          color: var(--primary-text-color, #212121);
        }
        .check-row input {
          width: auto;
          min-height: auto;
        }
        .check-row small {
          display: block;
          color: var(--secondary-text-color, #727272);
          overflow-wrap: anywhere;
        }
        .entity-row {
          display: grid;
          grid-template-columns: minmax(160px, 1.5fr) minmax(120px, 1fr) minmax(80px, 0.7fr) minmax(80px, 0.7fr) auto;
          gap: 8px;
          align-items: end;
        }
        .muted {
          color: var(--secondary-text-color, #727272);
          font-size: 12px;
        }
        .error {
          color: var(--error-color, #db4437);
          font-size: 12px;
        }
        @media (max-width: 760px) {
          .grid,
          .entity-row {
            grid-template-columns: 1fr;
          }
        }
      </style>
    `;
  }

  _escape(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
}

registerOrPatchCardElement("map-layer-card", MapLayerCard);
registerOrPatchCardElement("map-layer-map-card", class extends MapLayerCard {});
registerOrPatchCardElement("map-layer-card-editor", MapLayerCardEditor);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "map-layer-card",
  name: "Map Layer Card",
  description: "Renders registered map-layer providers as transparent XYZ overlays.",
});
