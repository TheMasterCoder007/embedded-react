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

import {createContext, type ReactNode, useContext, useEffect, useState} from "react";
import EventBus, {Events} from "../infrastructure/events/event-bus";
import {ThemeMode} from "../domain/settings/settings.types";
import type {SettingsService} from "../domain/settings/settings.service";

export interface ThemeContextValue {
    themeMode: ThemeMode;
    setThemeMode: (themeMode: ThemeMode) => void;
}

interface ThemeProviderProps {
    eventBus: EventBus;
    settingsService: SettingsService;
    children: ReactNode;
}

const ThemeContext = createContext<ThemeContextValue>({themeMode: ThemeMode.light, setThemeMode: () => {}});

/**
 * App Theme Provider
 *
 * @param eventBus - Event bus for theme change events
 * @param settingsService - Settings service for theme mode
 * @param children - Child components
 * @returns The ThemeProvider component
 */
export async function ThemeProvider({ eventBus, settingsService, children }: ThemeProviderProps): Promise<ReactNode> {
    const [themeMode, setThemeMode] = useState<ThemeMode>(settingsService.getThemeMode());

    useEffect(() => {
        const onThemeUpdated = (newThemeMode: ThemeMode) => {
            setThemeMode(newThemeMode);
        }

        eventBus.subscribe(Events.ThemeChanged, onThemeUpdated);

        return () => {
            eventBus.unsubscribe(Events.ThemeChanged, onThemeUpdated);
        }
    }, [eventBus]);

    const setTheme = async (newThemeMode: ThemeMode): Promise<void> => {
        await settingsService.setThemeMode(newThemeMode);
    }

    return (<ThemeContext.Provider value={{themeMode, setThemeMode: setTheme}}>
        {children}
    </ThemeContext.Provider>)
}

/**
 * Hook to access the current theme mode
 *
 * @returns The current theme mode
 */
export function useTheme(): ThemeContextValue {
    return useContext(ThemeContext);
}

