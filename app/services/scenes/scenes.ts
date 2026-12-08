import Vue from 'vue';
import without from 'lodash/without';
import { Subject } from 'rxjs';
import { mutation, StatefulService } from 'services/core/stateful-service';
import { TransitionsService } from 'services/transitions';
import { WindowsService } from 'services/windows';
import { SelectionService } from 'services/selection';
import { Scene, SceneItem, TSceneNode, EScaleType, EBlendingMode, EBlendingMethod } from './index';
import { SourcesService, ISource, ISourceAddOptions, TSourceType } from 'services/sources';
import { Inject } from 'services/core/injector';
import { IVideo, SceneFactory } from '../../../obs-api';
import { $t } from 'services/i18n';
import namingHelpers from 'util/NamingHelpers';
import uuid from 'uuid/v4';
import { DualOutputService } from 'services/dual-output';
import { orderNodesByDisplay } from 'services/dual-output/node-order';
import { SceneCollectionsService } from 'services/scene-collections';
import { TDisplayType, VideoSettingsService } from 'services/settings-v2/video';
import { InitAfter, ViewHandler } from 'services/core';

export type TSceneNodeModel = ISceneItem | ISceneItemFolder;

export interface IScene {
  id: string;
  name: string;
  nodes: (ISceneItem | ISceneItemFolder)[];
}

export interface ISceneNodeAddOptions {
  id?: string; // A new ID will be assigned if one is not provided
  sourceAddOptions?: ISourceAddOptions;
  select?: boolean; // Immediately select this source
  initialTransform?: IPartialTransform;
  display?: TDisplayType;
}

export interface ISceneItemInfo {
  id: string;
  sourceId: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  visible: boolean;
  crop: ICrop;
  locked?: boolean;
  rotation?: number;
  streamVisible?: boolean;
  recordingVisible?: boolean;
  scaleFilter?: EScaleType;
  blendingMode?: EBlendingMode;
  blendingMethod?: EBlendingMethod;
  display?: TDisplayType;
  output?: IVideo;
  position?: IVec2;
}

export interface IScenesState {
  activeSceneId: string;
  displayOrder: string[];
  scenes: Dictionary<IScene>;
}

export interface ISceneCreateOptions {
  duplicateSourcesFromScene?: string;
  sceneId?: string; // A new ID will be generated if one is not provided
  makeActive?: boolean;
}

export interface ITransform {
  position: IVec2;
  scale: IVec2;
  crop: ICrop;
  rotation: number;
}

export interface IPartialTransform {
  position?: Partial<IVec2>;
  scale?: Partial<IVec2>;
  crop?: Partial<ICrop>;
  rotation?: number;
}

export interface ISceneItemSettings {
  type?: TSourceType;
  transform: ITransform;
  visible: boolean;
  locked: boolean;
  streamVisible: boolean;
  recordingVisible: boolean;
  scaleFilter: EScaleType;
  blendingMode: EBlendingMode;
  blendingMethod: EBlendingMethod;
  output?: IVideo;
  display?: TDisplayType;
}

export interface IPartialSettings {
  transform?: IPartialTransform;
  visible?: boolean;
  locked?: boolean;
  streamVisible?: boolean;
  recordingVisible?: boolean;
  scaleFilter?: EScaleType;
  blendingMode?: EBlendingMode;
  blendingMethod?: EBlendingMethod;
  /**
   *  for obs.ISceneItem, the `output` property is `video`
   */
  output?: IVideo;
  display?: TDisplayType;
  position?: IVec2;
}

export interface ISceneItem extends ISceneItemSettings, ISceneItemNode {
  sceneItemId: string;
  sourceId: string;
  obsSceneItemId: number;
  sceneNodeType: 'item';
  scaleFilter: EScaleType;
  blendingMode: EBlendingMode;
  blendingMethod: EBlendingMethod;
  /**
   *  for obs.ISceneItem, the `output` property is `video`
   */
  output?: IVideo;
  position?: IVec2;
}

export interface ISceneItemActions {
  setSettings(settings: Partial<ISceneItemSettings>): void;
  setVisibility(visible: boolean): void;
  setTransform(transform: IPartialTransform): void;
  resetTransform(): void;
  flipX(): void;
  flipY(): void;
  stretchToScreen(): void;
  fitToScreen(): void;
  centerOnScreen(): void;
  rotate(deg: number): void;
  remove(): void;
  scale(scale: IVec2, origin: IVec2): void;
  scaleWithOffset(scale: IVec2, offset: IVec2): void;
  setStreamVisible(streamVisible: boolean): void;
  setRecordingVisible(recordingVisible: boolean): void;
  setScaleFilter(filter: EScaleType): void;
  setBlendingMode(mode: EBlendingMode): void;
  setBlendingMethod(method: EBlendingMethod): void;

  /**
   * only for scene sources
   */
  setContentCrop(): void;
}

export type TSceneNodeType = 'item' | 'folder';

export interface ISceneItemNode {
  id: string;
  sceneId: string;
  sceneNodeType: TSceneNodeType;
  parentId?: string;
  isRemoved?: boolean;
  display?: TDisplayType;
  output?: IVideo;
}

export interface ISceneItemFolder extends ISceneItemNode {
  name: string;
  sceneNodeType: 'folder';
}

class ScenesViews extends ViewHandler<IScenesState> {
  @Inject() private sourcesService: SourcesService;
  @Inject() private sceneCollectionsService: SceneCollectionsService;

  getScene(sceneId: string): Scene | null {
    const sceneModel = this.state.scenes[sceneId];
    if (!sceneModel) return null;
    return new Scene(sceneModel.id);
  }

  sceneSourcesForScene(sceneId: string): SceneItem[] {
    const scene = this.getScene(sceneId);
    if (!scene) return [];
    return scene.getItems().filter(sceneItem => sceneItem.type === 'scene');
  }

  get sceneNodeMaps() {
    return this.sceneCollectionsService.sceneNodeMaps || {};
  }

  get activeSceneNodeMap() {
    return this.sceneNodeMaps[this.activeSceneId] || {};
  }

  get activeSceneId() {
    return this.state.activeSceneId;
  }

  get activeScene() {
    if (this.activeSceneId) return this.getScene(this.activeSceneId);

    return null;
  }

  get scenes(): Scene[] {
    return this.state.displayOrder.map(id => this.getScene(id)!);
  }

  getSceneItems(): SceneItem[] {
    const sceneItems: SceneItem[] = [];
    this.scenes.forEach(scene => sceneItems.push(...scene.getItems()));
    return sceneItems;
  }

  getSceneItem(sceneItemId: string): SceneItem | null {
    for (const scene of this.scenes) {
      const sceneItem = scene.getItem(sceneItemId);
      if (sceneItem) return sceneItem;
    }
    return null;
  }

  getSceneItemsBySceneId(sceneId: string): SceneItem[] | undefined {
    const scene: Scene | null = this.getScene(sceneId);
    if (!scene) return;
    return scene.getItems();
  }

  getSceneNodesBySceneId(sceneId: string): TSceneNode[] | undefined {
    const scene: Scene | null = this.getScene(sceneId);
    if (!scene) return;
    return scene.getNodes();
  }

  /**
   * Returns an array of all scene items across all scenes
   * referencing the given source id.
   * @param sourceId The source id
   */
  getSceneItemsBySourceId(sourceId: string): SceneItem[] {
    const items: SceneItem[] = [];

    this.scenes.forEach(scene => {
      scene.getItems().forEach(item => {
        if (item.sourceId === sourceId) {
          items.push(item);
        }
      });
    });

    return items;
  }

  getSceneNode(nodeId: string) {
    for (const scene of this.scenes) {
      const sceneNode = scene.getNode(nodeId);
      if (sceneNode) return sceneNode;
    }
    return null;
  }

  getNodeVisibility(sceneNodeId: string, sceneId: string) {
    const nodeModel: TSceneNode | null = this.getSceneNode(sceneNodeId);
    if (!nodeModel) return false;

    if (nodeModel instanceof SceneItem) {
      return nodeModel?.visible;
    }

    // to determine if a folder is visible, check the visibility of the child nodes
    const scene = this.getScene(sceneId);
    if (!scene) return false;
    return scene.getItemsForNode(sceneNodeId).some(i => i.visible);
  }

  getNodeDisplay(nodeId: string, sceneId: string): TDisplayType {
    const sceneNodeMap = sceneId ? this.sceneNodeMaps[sceneId] : this.activeSceneNodeMap;

    if (sceneNodeMap && Object.values(sceneNodeMap).includes(nodeId)) {
      return 'vertical';
    }

    // return horizontal by default because if the sceneNodeMap doesn't exist
    // dual output has never been toggled on with this scene active
    return 'horizontal';
  }

  getHorizontalNodeId(verticalNodeId: string, sceneId?: string): string | undefined {
    const sceneNodeMap = sceneId ? this.sceneNodeMaps[sceneId] : this.activeSceneNodeMap;
    if (!sceneNodeMap) return;

    return Object.keys(sceneNodeMap).find(
      (horizontalNodeId: string) => sceneNodeMap[horizontalNodeId] === verticalNodeId,
    );
  }

  getVerticalNodeId(horizontalNodeId: string, sceneId?: string): string | undefined {
    const sceneNodeMap = sceneId ? this.sceneNodeMaps[sceneId] : this.activeSceneNodeMap;
    if (!sceneNodeMap) return;

    return Object.values(sceneNodeMap).find(
      (verticalNodeId: string) => sceneNodeMap[horizontalNodeId] === verticalNodeId,
    );
  }

  getDualOutputPartnerId(sceneNodeId: string): string | undefined {
    const partnerId = this.getHorizontalNodeId(sceneNodeId) ?? this.getVerticalNodeId(sceneNodeId);
    return partnerId;
  }

  getDualOutputPartnerItem(sceneNodeId: string): SceneItem | null {
    const partnerId = this.getDualOutputPartnerId(sceneNodeId);
    if (!partnerId) return null;
    return this.getSceneItem(partnerId);
  }

  getDualOutputPartnerNode(sceneNodeId: string): TSceneNode | null {
    const partnerId = this.getDualOutputPartnerId(sceneNodeId);
    if (!partnerId) return null;
    return this.getSceneNode(partnerId);
  }

  async toggleNodeVisibility(sceneNodeId: string, visible?: boolean) {
    const node: TSceneNode | null = this.getSceneNode(sceneNodeId);
    if (!node) return;

    // Handle node visibility
    if (node instanceof SceneItem) {
      const toggleVisible = visible ?? !node.visible;
      const partnerSceneItem = this.getDualOutputPartnerItem(sceneNodeId);

      if (partnerSceneItem) {
        if (toggleVisible && !partnerSceneItem.visible) {
          // When making nodes visible for dual output scene collections, set visibility to false for the partner node
          // to trigger state change so that sources with video will sync
          partnerSceneItem.setVisibility(false);
          await new Promise(resolve => setTimeout(resolve, 50));
        }

        // Set visibility for partner node
        partnerSceneItem.setVisibility(toggleVisible);

        // Sync audio for dual output scene items. This is mostly important when hiding a source so that audio
        // will not continue to play from the source in the opposite display.
        if (node.getModel().audio) {
          this.sourcesService.setMuted(partnerSceneItem.sourceId, !toggleVisible);
        }
      }

      // Finally, set visibility for the node that was toggled
      node.setVisibility(toggleVisible);
    } else {
      // To toggle a folder's visibility, toggle the visibility of the child nodes
      const items = node?.getItems() ?? [];
      const isFolderVisible = items.some(i => i.visible);
      items.forEach(i => {
        const visibility = visible ?? !isFolderVisible;
        i.setVisibility(visibility);
        this.toggleNodeVisibility(i.id, visibility);
      });
    }
  }
}

@InitAfter('DualOutputService')
export class ScenesService extends StatefulService<IScenesState> {
  @Inject() private dualOutputService: DualOutputService;

  static initialState: IScenesState = {
    activeSceneId: '',
    displayOrder: [],
    scenes: {},
  };

  get views() {
    return new ScenesViews(this.state);
  }

  sceneAdded = new Subject<IScene>();
  sceneRemoved = new Subject<IScene>();
  sceneSwitched = new Subject<IScene>();
  itemAdded = new Subject<ISceneItem>();
  itemRemoved = new Subject<ISceneItem>();
  itemUpdated = new Subject<ISceneItem>();

  @Inject() private windowsService: WindowsService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private transitionsService: TransitionsService;
  @Inject() private selectionService: SelectionService;
  @Inject() private videoSettingsService: VideoSettingsService;

  /**
   * Linux capture sources are created with unknown dimensions because the device,
   * screen, or portal stream is only negotiated afterwards. When the first real
   * dimensions arrive, an untouched scene item suddenly jumps from nothing to its
   * native size, which usually overflows the canvas and pushes the editing handles
   * off screen so the item can no longer be adjusted.
   */
  private static readonly linuxDeferredSizeCaptureTypes: TSourceType[] = [
    'xshm_input',
    'xshm_input_v2',
    'xcomposite_input',
    'v4l2_input',
    'pipewire-screen-capture-source',
    'pipewire-desktop-capture-source',
    'pipewire-window-capture-source',
  ];

  /**
   * Newly added scene items of Linux capture sources eligible for automatic
   * fitting, with the last dimensions and transform observed for each one.
   * An item stays watched while the user has not applied any transform of
   * their own, so that dimension changes during the initial source
   * configuration (for example, picking a larger monitor in the properties
   * dialog) are fitted as well. The first user-applied transform, including
   * a deliberate reset, ends the automatic fitting for good.
   */
  private watchedLinuxFitItems = new Map<
    string,
    {
      width: number;
      height: number;
      x: number;
      y: number;
      scaleX: number;
      scaleY: number;
      rotation: number;
      cropTop: number;
      cropBottom: number;
      cropLeft: number;
      cropRight: number;
    }
  >();

  init() {
    if (process.platform !== 'linux') return;

    this.itemAdded.subscribe(item => {
      this.trackLinuxFitItem(item);
    });

    this.itemUpdated.subscribe(item => {
      this.unwatchTransformedLinuxFitItem(item);
    });

    this.itemRemoved.subscribe(item => {
      this.watchedLinuxFitItems.delete(item.id);
    });

    this.sourcesService.sourceUpdated.subscribe(source => {
      this.fitWatchedLinuxCaptureItems(source);
    });
  }

  /**
   * Handle a newly added item of a Linux capture source. When the dimensions
   * are already known at creation time, the item can be fitted immediately;
   * otherwise the fit happens once the first real dimensions arrive. Items
   * that already carry an explicit transform are excluded so that restored or
   * deliberately positioned items are never adjusted.
   */
  private trackLinuxFitItem(item: ISceneItem) {
    const source = this.sourcesService.views.getSource(item.sourceId);
    if (!source) return;
    if (!ScenesService.linuxDeferredSizeCaptureTypes.includes(source.type)) return;
    if (!this.isUntouchedTransform(item.transform)) return;

    const width = source.width || 0;
    const height = source.height || 0;

    this.watchedLinuxFitItems.set(item.id, {
      width,
      height,
      ...this.transformSnapshot(item.transform),
    });

    if (width && height) {
      const sceneItem = this.views.getScene(item.sceneId)?.getItem(item.id);
      if (sceneItem) this.fitLinuxCaptureItemIfNeeded(sceneItem, width, height);
    }
  }

  /**
   * Ids of items whose transform is currently being applied by the automatic
   * fit itself, so that the resulting update is not mistaken for a user edit.
   */
  private fittingLinuxItemIds = new Set<string>();

  /**
   * Stop watching an item once its transform changes, whether the user moved
   * or scaled it or deliberately reset it. Items never touched by the user
   * never emit a transform change, so they stay watched.
   */
  private unwatchTransformedLinuxFitItem(item: ISceneItem) {
    if (this.fittingLinuxItemIds.has(item.id)) return;
    const watched = this.watchedLinuxFitItems.get(item.id);
    if (!watched) return;

    if (!this.transformMatchesSnapshot(item.transform, watched)) {
      this.watchedLinuxFitItems.delete(item.id);
    }
  }

  /**
   * Fit watched scene items of a Linux capture source when its dimensions
   * actually change. Renames and property edits re-emit the same dimensions
   * and must not trigger the fit again.
   */
  private fitWatchedLinuxCaptureItems(source: ISource) {
    if (!this.watchedLinuxFitItems.size) return;
    if (!source.width || !source.height) return;
    if (!ScenesService.linuxDeferredSizeCaptureTypes.includes(source.type)) return;

    this.views.scenes.forEach(scene => {
      scene.getItems().forEach(item => {
        if (item.sourceId !== source.sourceId) return;
        const watched = this.watchedLinuxFitItems.get(item.id);
        if (!watched) return;

        if (watched.width === source.width && watched.height === source.height) return;
        watched.width = source.width;
        watched.height = source.height;

        this.fitLinuxCaptureItemIfNeeded(item, source.width, source.height);
      });
    });
  }

  /**
   * Fit an item to the canvas of its own display when the source overflows it,
   * so vertical copies in dual output mode use the vertical canvas. The check
   * looks at the displayed rectangle, not the native dimensions: a scale and
   * position computed for a previous monitor may push the capture outside the
   * canvas even when the new dimensions would fit on their own. Items fully
   * visible as they are keep their transform: scaling them up would be just
   * as surprising as the overflow this fixes. The resulting transform becomes
   * the new watched snapshot, so further dimension changes during the initial
   * source configuration are fitted again until the user applies a transform
   * of their own.
   */
  private fitLinuxCaptureItemIfNeeded(item: SceneItem, width: number, height: number) {
    const display = item.display ?? 'horizontal';
    const { baseWidth, baseHeight } = this.videoSettingsService.baseResolutions[display];
    if (!baseWidth || !baseHeight) return;

    const watched = this.watchedLinuxFitItems.get(item.id);
    if (!watched) return;
    if (!this.transformMatchesSnapshot(item.transform, watched)) return;

    const { scale, position } = item.transform;
    const displayedWidth = width * scale.x;
    const displayedHeight = height * scale.y;

    // Centering can produce barely negative coordinates from floating point
    // rounding, which must not be interpreted as cropping
    const epsilon = 1e-6;
    const isFullyVisible =
      position.x >= -epsilon &&
      position.y >= -epsilon &&
      position.x + displayedWidth <= baseWidth + epsilon &&
      position.y + displayedHeight <= baseHeight + epsilon;
    if (isFullyVisible) return;

    this.fittingLinuxItemIds.add(item.id);
    try {
      item.fitToScreen(display);
    } finally {
      this.fittingLinuxItemIds.delete(item.id);
    }

    Object.assign(watched, this.transformSnapshot(item.transform));
  }

  private transformSnapshot(transform: ISceneItem['transform']) {
    const { scale, position, crop, rotation } = transform;
    return {
      x: position.x,
      y: position.y,
      scaleX: scale.x,
      scaleY: scale.y,
      rotation,
      cropTop: crop.top,
      cropBottom: crop.bottom,
      cropLeft: crop.left,
      cropRight: crop.right,
    };
  }

  private transformMatchesSnapshot(
    transform: ISceneItem['transform'],
    snapshot: {
      x: number;
      y: number;
      scaleX: number;
      scaleY: number;
      rotation: number;
      cropTop: number;
      cropBottom: number;
      cropLeft: number;
      cropRight: number;
    },
  ) {
    const { scale, position, crop, rotation } = transform;
    return (
      scale.x === snapshot.scaleX &&
      scale.y === snapshot.scaleY &&
      position.x === snapshot.x &&
      position.y === snapshot.y &&
      rotation === snapshot.rotation &&
      crop.top === snapshot.cropTop &&
      crop.bottom === snapshot.cropBottom &&
      crop.left === snapshot.cropLeft &&
      crop.right === snapshot.cropRight
    );
  }

  private isUntouchedTransform(transform: ISceneItem['transform']) {
    const { scale, position } = transform;
    return scale.x === 1 && scale.y === 1 && position.x === 0 && position.y === 0;
  }

  @mutation()
  private ADD_SCENE(id: string, name: string) {
    Vue.set<IScene>(this.state.scenes, id, {
      id,
      name,
      nodes: [],
    });
    this.state.displayOrder.push(id);
  }

  @mutation()
  private REMOVE_SCENE(id: string) {
    Vue.delete(this.state.scenes, id);

    this.state.displayOrder = without(this.state.displayOrder, id);
  }

  @mutation()
  private MAKE_SCENE_ACTIVE(id: string) {
    this.state.activeSceneId = id;
  }

  @mutation()
  private SET_SCENE_ORDER(order: string[]) {
    // Exclude scenes that don't exist from the display order
    // This enforces the correctness of the displayOrder.
    const sanitizedOrder = order.filter(id => this.state.scenes[id]);
    this.state.displayOrder = sanitizedOrder;
  }

  createScene(name: string, options: ISceneCreateOptions = {}) {
    // Get an id to identify the scene on the frontend
    const id = options.sceneId || `scene_${uuid()}`;
    this.ADD_SCENE(id, name);
    const obsScene = SceneFactory.create(id);
    this.sourcesService.addSource(obsScene.source, name, { sourceId: id, display: 'horizontal' });

    if (options.duplicateSourcesFromScene) {
      const newScene = this.views.getScene(id)!;
      const oldScene = this.views.getScene(options.duplicateSourcesFromScene);
      if (!oldScene) return;

      oldScene
        .getItems()
        .slice()
        .reverse()
        .forEach(item => {
          const display = item?.display ?? this.views.getNodeDisplay(item.id, id);

          const newItem = newScene.addSource(item.sourceId, { display });

          /**
           * when creating the scene in dual output mode
           * also create scene items for the vertical display
           */
          if (this.dualOutputService.views.dualOutputMode) {
            this.dualOutputService.actions.createOrAssignOutputNode(newItem, 'vertical', false, id);
          }
        });
    }

    this.sceneAdded.next(this.state.scenes[id]);
    if (options.makeActive) this.makeSceneActive(id);

    return this.views.getScene(id);
  }

  canRemoveScene() {
    return Object.keys(this.state.scenes).length > 1;
  }

  removeScene(id: string, force = false): IScene | null {
    if (!force && Object.keys(this.state.scenes).length < 2) {
      return null;
    }

    const scene = this.views.getScene(id);
    if (!scene) return null;
    const sceneModel = this.state.scenes[id];

    // remove all sources from scene
    scene.getItems().forEach(sceneItem => scene.removeItem(sceneItem.sceneItemId));

    // remove scene from other scenes if it has been added as a source
    this.views.getSceneItems().forEach(sceneItem => {
      if (sceneItem.sourceId !== scene.id) return;
      sceneItem.getScene().removeItem(sceneItem.sceneItemId);
    });

    if (this.state.activeSceneId === id) {
      const sceneIds = Object.keys(this.state.scenes).filter(sceneId => sceneId !== id);

      if (sceneIds[0]) {
        this.makeSceneActive(sceneIds[0]);
      }
    }

    this.REMOVE_SCENE(id);
    this.sceneRemoved.next(sceneModel);
    return sceneModel;
  }

  setLockOnAllScenes(locked: boolean) {
    this.views.scenes.forEach(scene => scene.setLockOnAllItems(locked));
  }

  getSourceItemCount(sourceId: string): number {
    let count = 0;

    this.views.scenes.forEach(scene => {
      scene.getItems().forEach(sceneItem => {
        if (sceneItem.sourceId === sourceId) count += 1;
      });
    });

    return count;
  }

  getSceneIds(): string[] {
    return Object.keys(this.state.scenes);
  }

  makeSceneActive(id: string): boolean {
    const scene = this.views.getScene(id);
    if (!scene) return false;

    const activeScene = this.views.activeScene;

    if (this.dualOutputService.views.dualOutputMode && id !== this.state.activeSceneId) {
      this.dualOutputService.setIsLoading(true);
    }

    this.MAKE_SCENE_ACTIVE(id);

    this.transitionsService.transition(activeScene && activeScene.id, scene.id);
    this.sceneSwitched.next(scene.getModel());
    return true;
  }

  setSceneOrder(order: string[]) {
    this.SET_SCENE_ORDER(order);
  }

  // Utility functions / getters

  getModel(): IScenesState {
    return this.state;
  }

  createAndAddSource(
    sceneId: string,
    sourceName: string,
    sourceType: TSourceType,
    settings: Dictionary<unknown>,
  ) {
    const scene = this.views.getScene(sceneId);
    if (!scene) {
      throw new Error(`Can't find scene with ID: ${sceneId}`);
    }

    const sceneItem = scene.createAndAddSource(sourceName, sourceType, settings);

    if (this.dualOutputService.views.hasSceneNodeMaps) {
      this.dualOutputService.createPartnerNode(sceneItem);
      orderNodesByDisplay(scene);
      /* For some reason dragging items after enabling dual output makes them
       * duplicate, associate selection on switch to mitigate this issue
       */
      this.selectionService.associateSelectionWithDisplay('vertical');
    }

    return sceneItem.sceneItemId;
  }

  // TODO: Remove all of this in favor of the new "views" methods
  // getScene(id: string): Scene | null {
  //   return !this.state.scenes[id] ? null : new Scene(id);
  // }

  // getSceneItem(sceneItemId: string): SceneItem | null {
  //   for (const scene of this.scenes) {
  //     const sceneItem = scene.getItem(sceneItemId);
  //     if (sceneItem) return sceneItem;
  //   }
  //   return null;
  // }

  // getSceneItems(): SceneItem[] {
  //   const sceneItems: SceneItem[] = [];
  //   this.scenes.forEach(scene => sceneItems.push(...scene.getItems()));
  //   return sceneItems;
  // }

  // getScenes(): Scene[] {
  //   return this.scenes;
  // }

  // get scenes(): Scene[] {
  //   return uniqBy(this.state.displayOrder.map(id => this.getScene(id)), x => x.id);
  // }

  // get activeSceneId(): string {
  //   return this.state.activeSceneId;
  // }

  // get activeScene(): Scene {
  //   return this.getScene(this.state.activeSceneId);
  // }

  suggestName(name: string): string {
    if (!this.views.activeScene) return name;
    const activeScene = this.views.activeScene!;
    return namingHelpers.suggestName(name, (name: string) => {
      const ind = activeScene.getNodes().findIndex(node => node.name === name);
      return ind !== -1;
    });
  }

  showNameScene(options: { rename?: string; itemsToGroup?: string[] } = {}) {
    this.windowsService.showWindow({
      componentName: 'NameScene',
      title: options.rename ? $t('Rename Scene') : $t('Name Scene'),
      queryParams: options,
      size: {
        width: 400,
        height: 250,
      },
    });
  }

  showNameFolder(
    options: {
      sceneId?: string;
      renameId?: string;
      itemsToGroup?: string[];
      parentId?: string;
    } = {},
  ) {
    const sceneId = options.sceneId || this.views.activeSceneId;
    this.windowsService.showWindow({
      componentName: 'NameFolder',
      title: options.renameId ? $t('Rename Folder') : $t('Name Folder'),
      queryParams: { ...options, sceneId },
      size: {
        width: 400,
        height: 250,
      },
    });
  }

  showDuplicateScene(sceneName: string) {
    this.windowsService.showWindow({
      componentName: 'NameScene',
      title: $t('Name Scene'),
      queryParams: { sceneToDuplicate: sceneName },
      size: {
        width: 400,
        height: 250,
      },
    });
  }

  /**
   * Repair the scene collection from different potential issues
   * This is an experimental feature
   */
  repair() {
    const scenes = this.views.scenes;
    const visitedSourcesIds: string[] = [];

    // validate sceneItems for each scene
    for (const scene of scenes) {
      // delete loops in the parent->child relationships
      const visitedNodeIds: string[] = [];
      this.traverseScene(scene.id, node => {
        if (visitedNodeIds.includes(node.id)) {
          console.log('Remove looped item', node.name);
          node.setParent('');
          node.remove();
          this.repair();
          return false;
        }
        visitedNodeIds.push(node.id);
        if (node.isItem()) visitedSourcesIds.push(node.sourceId);
        return true;
      });

      // delete unreachable items
      const allNodes = scene.getNodes();
      for (const node of allNodes) {
        if (!visitedNodeIds.includes(node.id)) {
          console.log('Remove unreachable item', node.name, node.id);
          node.setParent('');
          node.remove();
          this.repair();
          return;
        }
      }
    }

    // delete unreachable sources which don't belong any scene
    this.sourcesService.views
      .getSources()
      .filter(source => !source.channel && source.type !== 'scene')
      .forEach(source => {
        if (!visitedSourcesIds.includes(source.sourceId)) {
          console.log('Remove Unreachable source', source.name, source.sourceId);
          source.remove();
        }
      });
    console.log('repairing finished');
  }

  /**
   * Apply a callback for each sceneNode
   * Stop traversing if the callback returns false
   */
  private traverseScene(
    sceneId: string,
    cb: (node: TSceneNode) => boolean,
    nodeId?: string,
  ): boolean {
    let canContinue = true;
    const scene = this.views.getScene(sceneId);
    if (!scene) return false;

    // traverse root-level
    if (!nodeId) {
      const rootNodes = scene.getRootNodes();
      for (const node of rootNodes) {
        canContinue = this.traverseScene(sceneId, cb, node.id);
        if (!canContinue) return false;
      }
      return true;
    }

    // traverse a scene-node
    const node = scene.getNode(nodeId);
    if (!node) return false;

    if (node.isItem()) {
      canContinue = cb(node);
      if (!canContinue) return false;
    } else if (node.isFolder()) {
      canContinue = cb(node);
      if (!canContinue) return false;
      for (const childId of node.childrenIds) {
        canContinue = this.traverseScene(sceneId, cb, childId);
        if (!canContinue) return false;
      }
    }
    return true;
  }
}
