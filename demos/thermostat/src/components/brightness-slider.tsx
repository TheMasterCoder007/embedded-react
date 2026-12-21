import {useEffect, useRef, useState} from 'react';
import type {SettingsService} from '../domain/settings/settings.service';
import {type Int, PanResponder, StyleSheet, View} from 'embedded-react';
import EventBus, {Events} from '../infrastructure/events/event-bus';
import {useTheme} from '../providers/theme-provider';
import {darkThemeColors, lightThemeColors, type Theme} from '../styles/colors';
import {ThemeMode} from '../domain/settings/settings.types';

const TRACK_WIDTH = 300;
const MIN_LEVEL = 10;
const MAX_LEVEL = 100;

interface BrightnessSliderProps {
  eventBus: EventBus;
  settingsService: SettingsService;
}

export function BrightnessSlider({
  eventBus,
  settingsService,
}: BrightnessSliderProps) {
  const [level, setLevel] = useState<Int>(settingsService.getBrightness());
  const current = useRef(0);
  const atStart = useRef(0);

  const {themeMode} = useTheme();
  const theme: Theme =
    themeMode === ThemeMode.dark ? darkThemeColors : lightThemeColors;

  useEffect(() => {
    const onBrightnessChanged = (brightness: Int): void => {
      current.current = brightness;
      setLevel(brightness);
    };

    eventBus.subscribe(Events.ScreenBrightnessChanged, onBrightnessChanged);

    return () => {
      eventBus.unsubscribe(Events.ScreenBrightnessChanged, onBrightnessChanged);
    };
  }, []);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        atStart.current = settingsService.getBrightness();
        current.current = atStart.current;
      },
      onPanResponderMove: async (_event, gesture): Promise<void> => {
        const moved = Math.round((gesture.dx * MAX_LEVEL) / TRACK_WIDTH);
        const next = Math.min(
          MAX_LEVEL,
          Math.max(MIN_LEVEL, atStart.current + moved),
        );
        await settingsService.changeBrightness(next);
      },
      onPanResponderRelease: async (): Promise<void> => {
        await settingsService.saveBrightness(current.current);
      },
    }),
  ).current;

  return (
    <View
      style={[styles.track, {backgroundColor: theme.sliderBackground}]}
      {...pan.panHandlers}>
      <View
        style={[
          styles.fill,
          {
            backgroundColor: theme.sliderForeground,
            width: (TRACK_WIDTH * level) / MAX_LEVEL,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    display: 'flex',
    width: TRACK_WIDTH,
    height: 40,
    borderRadius: 20,
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
  },
  fill: {
    height: 40,
    borderRadius: 20,
  },
});
