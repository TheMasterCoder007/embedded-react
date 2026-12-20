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

import EventBus, {Events} from "../../infrastructure/events/event-bus";
import {ThemeMode} from "./settings.types";

export class SettingsService {
    private eventBus: EventBus;
    private themeMode: ThemeMode;

    constructor(eventBus: EventBus) {
        this.eventBus = eventBus;
        this.themeMode = ThemeMode.light;
    }

    getThemeMode(): ThemeMode {
        return this.themeMode;
    }

    async setThemeMode(themeMode: ThemeMode): Promise<void> {
        this.themeMode = themeMode;
        await this.eventBus.publish(Events.ThemeChanged, themeMode);
    }
}