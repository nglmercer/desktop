// This service handles listening to keypresses
// with node-libuiohook.  This is a super simple
// service, and really just serves to ensure that
// the module is required properly and to define
// a typed interface around it.

import { Service } from './core/service';
import * as remote from '@electron/remote';

export type TKeyEventType = 'registerKeydown' | 'registerKeyup';

export interface IKeyBinding {
  callback?: () => void;
  eventType: TKeyEventType;
  key: string; // Is key code
  modifiers: {
    alt: boolean;
    ctrl: boolean;
    shift: boolean;
    meta: boolean;
  };
}

/**
 * Node libuiohook is a native addon for binding global hotkeys
 */
interface INodeLibuiohook {
  registerCallback(binding: IKeyBinding): boolean;
  unregisterCallback(binding: IKeyBinding): void;
  unregisterAllCallbacks(): void;
  startHook(): void;
  stopHook(): void;
}

interface IUiohookInputEvent {
  keycode?: number;
  button?: number;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

interface IUiohookNapi {
  start(): void;
  stop(): void;
  on(
    event: 'keydown' | 'keyup' | 'mousedown' | 'mouseup',
    listener: (event: IUiohookInputEvent) => void,
  ): unknown;
}

interface IUiohookNapiModule {
  uIOhook: IUiohookNapi;
  UiohookKey: Dictionary<number>;
}

/**
 * Linux adapter for uiohook-napi. It preserves the small node-libuiohook
 * interface used by this service while supporting real keydown/keyup events.
 * X11/XWayland is required; Wayland does not expose truly global input hooks.
 */
class LinuxUiohookAdapter implements INodeLibuiohook {
  private registeredBindings: IKeyBinding[] = [];
  private listenersAttached = false;

  constructor(private module: IUiohookNapiModule) {}

  registerCallback(binding: IKeyBinding): boolean {
    if (this.getKeyCode(binding.key) == null && this.getMouseButton(binding.key) == null) {
      return false;
    }
    this.registeredBindings.push(binding);
    return true;
  }

  unregisterCallback(binding: IKeyBinding): void {
    const signature = this.getBindingSignature(binding);
    this.registeredBindings = this.registeredBindings.filter(
      registeredBinding => this.getBindingSignature(registeredBinding) !== signature,
    );
  }

  unregisterAllCallbacks(): void {
    this.registeredBindings = [];
  }

  startHook(): void {
    if (!this.listenersAttached) {
      this.module.uIOhook.on('keydown', event => this.handleInputEvent(event, 'registerKeydown'));
      this.module.uIOhook.on('keyup', event => this.handleInputEvent(event, 'registerKeyup'));
      this.module.uIOhook.on('mousedown', event => this.handleInputEvent(event, 'registerKeydown'));
      this.module.uIOhook.on('mouseup', event => this.handleInputEvent(event, 'registerKeyup'));
      this.listenersAttached = true;
    }

    this.module.uIOhook.start();
  }

  stopHook(): void {
    this.module.uIOhook.stop();
  }

  private handleInputEvent(event: IUiohookInputEvent, eventType: TKeyEventType) {
    this.registeredBindings.forEach(binding => {
      if (binding.eventType !== eventType) return;
      if (binding.key == null) return;

      const mouseButton = this.getMouseButton(binding.key);
      if (mouseButton != null) {
        if (event.button !== mouseButton) return;
      } else if (this.getKeyCode(binding.key) !== event.keycode) {
        return;
      }

      // libuiohook reports keyup after modifier state may already have changed,
      // so modifier matching is only reliable for keydown. This also matches
      // node-libuiohook's behavior.
      if (eventType === 'registerKeydown' && !this.modifiersMatch(binding, event)) return;

      binding.callback();
    });
  }

  private modifiersMatch(binding: IKeyBinding, event: IUiohookInputEvent) {
    return (
      binding.modifiers.alt === event.altKey &&
      binding.modifiers.ctrl === event.ctrlKey &&
      binding.modifiers.meta === event.metaKey &&
      binding.modifiers.shift === event.shiftKey
    );
  }

  private getMouseButton(key: string): number {
    const mouseButtons: Dictionary<number> = {
      LeftMouseButton: 1,
      RightMouseButton: 2,
      MiddleMouseButton: 3,
      X1MouseButton: 4,
      X2MouseButton: 5,
    };

    return mouseButtons[key];
  }

  private getKeyCode(key: string): number {
    const keyMatch = key.match(/^Key([A-Z])$/);
    if (keyMatch) return this.module.UiohookKey[keyMatch[1]];

    const digitMatch = key.match(/^Digit([0-9])$/);
    if (digitMatch) return this.module.UiohookKey[digitMatch[1]];

    const numpadMatch = key.match(/^Numpad([0-9])$/);
    if (numpadMatch) return this.module.UiohookKey[`Numpad${numpadMatch[1]}`];

    const functionKeyMatch = key.match(/^F(?:[1-9]|1[0-9]|2[0-4])$/);
    if (functionKeyMatch) return this.module.UiohookKey[key];

    const namedKeys: Dictionary<string> = {
      Backspace: 'Backspace',
      Tab: 'Tab',
      Enter: 'Enter',
      NumpadEnter: 'NumpadEnter',
      CapsLock: 'CapsLock',
      Escape: 'Escape',
      Space: 'Space',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      End: 'End',
      Home: 'Home',
      ArrowLeft: 'ArrowLeft',
      ArrowUp: 'ArrowUp',
      ArrowRight: 'ArrowRight',
      ArrowDown: 'ArrowDown',
      Insert: 'Insert',
      Delete: 'Delete',
      NumpadMultiply: 'NumpadMultiply',
      NumpadAdd: 'NumpadAdd',
      NumpadSubtract: 'NumpadSubtract',
      NumpadDecimal: 'NumpadDecimal',
      NumpadDivide: 'NumpadDivide',
      Semicolon: 'Semicolon',
      Equal: 'Equal',
      Comma: 'Comma',
      Minus: 'Minus',
      Period: 'Period',
      Slash: 'Slash',
      Backquote: 'Backquote',
      BracketLeft: 'BracketLeft',
      Backslash: 'Backslash',
      BracketRight: 'BracketRight',
      Quote: 'Quote',
      ControlLeft: 'Ctrl',
      ControlRight: 'CtrlRight',
      AltLeft: 'Alt',
      AltRight: 'AltRight',
      ShiftLeft: 'Shift',
      ShiftRight: 'ShiftRight',
      MetaLeft: 'Meta',
      MetaRight: 'MetaRight',
      NumLock: 'NumLock',
      ScrollLock: 'ScrollLock',
      PrintScreen: 'PrintScreen',
    };

    return namedKeys[key] ? this.module.UiohookKey[namedKeys[key]] : undefined;
  }

  private getBindingSignature(binding: IKeyBinding) {
    return JSON.stringify({
      key: binding.key,
      eventType: binding.eventType,
      modifiers: {
        alt: !!binding.modifiers.alt,
        ctrl: !!binding.modifiers.ctrl,
        shift: !!binding.modifiers.shift,
        meta: !!binding.modifiers.meta,
      },
    });
  }
}

export class KeyListenerService extends Service {
  private libuiohook: INodeLibuiohook;

  // key -> namepsace -> function
  bindings: Dictionary<Dictionary<IKeyBinding>> = {};

  hookStarted = false;

  init() {
    if (process.platform === 'linux') {
      try {
        this.libuiohook = new LinuxUiohookAdapter(remote.require('uiohook-napi'));
        return;
      } catch (e: unknown) {
        console.warn('uiohook-napi is unavailable on Linux; global hotkeys are disabled');
        this.libuiohook = {
          registerCallback: () => false,
          unregisterCallback: () => {},
          unregisterAllCallbacks: () => {},
          startHook: () => {},
          stopHook: () => {},
        };
        return;
      }
    }

    this.libuiohook = remote.require('node-libuiohook');
  }

  unregisterAll(namespace = 'global') {
    Object.keys(this.bindings).forEach(keystr => {
      if (this.bindings[keystr][namespace]) {
        this.unregister(this.bindings[keystr][namespace], namespace);
      }
    });
  }

  register(binding: IKeyBinding, namespace = 'global') {
    if (!this.hookStarted) {
      this.libuiohook.startHook();
      this.hookStarted = true;
    }

    // An empty string is not valid
    if (!binding.key) return;
    const keystr = this.getKeyString(binding);

    // If no other namespaces have bound this key, create a new key object
    // and binding it with libuiohook.
    if (!this.bindings[keystr]) {
      const success = this.libuiohook.registerCallback({
        ...binding,
        callback: () => {
          Object.keys(this.bindings[keystr]).forEach(namespace => {
            this.bindings[keystr][namespace].callback();
          });
        },
      });

      if (!success) return;

      this.bindings[keystr] = {};
    }

    this.bindings[keystr][namespace] = binding;

    return true;
  }

  unregister(binding: IKeyBinding, namespace = 'global') {
    const keystr = this.getKeyString(binding);
    delete this.bindings[keystr][namespace];
    if (Object.keys(this.bindings[keystr]).length === 0) {
      delete this.bindings[keystr];
      this.libuiohook.unregisterCallback(binding);
    }
  }

  shutdown() {
    if (this.hookStarted) {
      this.libuiohook.unregisterAllCallbacks();
      this.libuiohook.stopHook();
    }
  }

  // Returns a string used for fast lookup of this keybinding
  private getKeyString(binding: IKeyBinding) {
    return (
      `${binding.key}-${binding.eventType}-${!!binding.modifiers.alt}-` +
      `${!!binding.modifiers.ctrl}-${!!binding.modifiers.shift}-${!!binding.modifiers.meta}`
    );
  }
}
