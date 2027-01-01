/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type {ThemeMode} from '../../domain/settings/settings.types';
import type {Int} from 'embedded-react';

/*----------------------------------------------------------------------------------------------------------------------
 - Types : Interfaces : Enums
 ---------------------------------------------------------------------------------------------------------------------*/

type EventHandler<E extends Events> = (
  payload: EventPayloads[E],
) => void | Promise<void>;

type StoredEventHandler = (payload: unknown) => void | Promise<void>;

export enum Events {
  // settings
  ThemeChanged,
  ScreenBrightnessChanged,
}

interface EventPayloads {
  // settings events
  [Events.ThemeChanged]: ThemeMode;
  [Events.ScreenBrightnessChanged]: Int;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Classes: EventBus
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief EventBus is a simple event bus that allows components to subscribe to events and publish events.
 */
class EventBus {
  private listeners: Map<Events, StoredEventHandler[]> = new Map();

  /**
   * @brief Subscribe to an event.
   *
   * @param event - Event to subscribe to.
   * @param handler - Handler to call when the event is published.
   */
  public subscribe<E extends Events>(event: E, handler: EventHandler<E>) {
    const handlers = this.listeners.get(event) || [];
    handlers.push(handler as StoredEventHandler);
    this.listeners.set(event, handlers);
  }

  /**
   * @brief Unsubscribe from an event.
   *
   * @param event - Event to unsubscribe from.
   * @param handler - Handler to unsubscribe.
   */
  public unsubscribe<E extends Events>(event: E, handler: EventHandler<E>) {
    const handlers = this.listeners.get(event) || [];
    const index = handlers.indexOf(handler as StoredEventHandler);
    if (index >= 0) {
      handlers.splice(index, 1);
      this.listeners.set(event, handlers);
    }
  }

  /**
   * @brief Publish an event.
   *
   * @param event - Event to publish.
   * @param data - Data to pass to the event handlers.
   */
  public async publish<E extends Events>(event: E, data: EventPayloads[E]) {
    const handlers = this.listeners.get(event) || [];
    for (const handler of handlers) {
      await handler(data);
    }
  }
}

export default EventBus;
