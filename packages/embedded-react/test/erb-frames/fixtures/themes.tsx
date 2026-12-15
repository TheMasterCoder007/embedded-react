// Themes: a choice by state between constant palettes in a context, a prop and a hook's result, and between the
// entries of two style sheets. THEME switches every color, size, gradient, shadow and transform at once.
import {createContext, useCallback, useContext, useState} from 'react';
import type {ReactNode} from 'react';
import {Dial, Pressable, StyleSheet, Switch, Text, View} from 'embedded-react';

const BASE = {radius: 6, accents: {cool: '#4fa9f5', heat: '#f2a64b'}};
const DARK = {
  ...BASE,
  surface: '#202428',
  text: '#f2f3f4',
  gap: 4,
  fill: 'linear-gradient(to right, #203040, #4060a0)',
  dial: {
    type: 'conic' as const,
    stops: [{color: '#203040'}, {color: '#4fa9f5'}],
  },
};
const LIGHT = {
  ...BASE,
  surface: '#ffffff',
  text: '#101112',
  gap: 10,
  accents: {cool: '#1d7fd6', heat: '#c87c1b'},
  fill: 'linear-gradient(to right, #ffe0a0, #f08040)',
  dial: {
    type: 'conic' as const,
    stops: [{color: '#ffe0a0'}, {color: '#c87c1b'}],
  },
};
type Palette = typeof DARK;

const Theme = createContext<{
  theme: Palette;
  dark: boolean;
  toggle: () => void;
}>({
  theme: LIGHT,
  dark: false,
  toggle: () => {},
});
const useTheme = () => useContext(Theme);

function ThemeProvider({children}: {children: ReactNode}) {
  const [dark, setDark] = useState(true);
  const toggle = useCallback(() => setDark(!dark), [dark]);
  return (
    <Theme.Provider value={{theme: dark ? DARK : LIGHT, dark, toggle}}>
      {children}
    </Theme.Provider>
  );
}

function useBadgeColors(dark: boolean) {
  return {
    back: dark ? '#304050' : '#d0e0f0',
    front: dark ? '#a0c0e0' : '#204060',
  };
}

const MODES = ['cool', 'heat'] as const;

function Mode({
  theme,
  name,
  strong,
}: {
  theme: Palette;
  name: (typeof MODES)[number];
  strong?: boolean;
}) {
  return (
    <View
      style={{
        flex: 1,
        height: 24,
        borderRadius: theme.radius,
        backgroundColor: strong ? theme.surface : theme.accents[name],
      }}
    />
  );
}

function Screen() {
  const {theme, dark, toggle} = useTheme();
  const badge = useBadgeColors(dark);
  const [on, setOn] = useState(false);
  const styles = dark ? darkStyles : lightStyles;
  return (
    <View style={dark ? darkStyles.root : lightStyles.root}>
      <Pressable style={styles.button} onPress={toggle}>
        <Text style={styles.label}>THEME</Text>
      </Pressable>
      <View style={{flexDirection: 'row', gap: theme.gap}}>
        {MODES.map(name => (
          <Mode key={name} theme={theme} name={name} />
        ))}
        <Mode theme={theme} name="cool" strong />
      </View>
      <View
        style={{height: 24, borderRadius: 6, backgroundImage: theme.fill}}
      />
      <View style={[shared.card, dark ? shared.cardDark : null]} />
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
        <Switch
          style={{width: 51, height: 31}}
          value={on}
          onValueChange={next => setOn(next)}
          thumbColor={theme.text}
          trackColor={{false: theme.accents.heat, true: theme.accents.cool}}
        />
        <Dial
          style={{width: 60, height: 60}}
          value={70}
          min={0}
          max={100}
          thickness={10}
          trackColor={theme.surface}
          indicatorGradient={theme.dial}
        />
        <View style={[shared.badge, {backgroundColor: badge.back}]}>
          <Text style={{fontSize: 12, color: badge.front}}>
            {dark ? 'dark' : 'light'}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <Screen />
    </ThemeProvider>
  );
}

const shared = StyleSheet.create({
  card: {
    width: '50%',
    height: 30,
    marginLeft: 20,
    borderRadius: 4,
    backgroundColor: '#e0a040',
    opacity: 0.5,
    transform: [{translateX: 4}, {rotate: '4deg'}],
  },
  cardDark: {
    width: '75%',
    backgroundColor: '#4060a0',
    opacity: 1,
    transform: [{translateX: 10}, {rotate: '-3deg'}],
  },
  badge: {padding: 6, borderRadius: 4},
});

const darkStyles = StyleSheet.create({
  root: {flex: 1, padding: 8, gap: 12, backgroundColor: '#0a0b0c'},
  button: {
    width: 100,
    height: 36,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#3060c0',
    shadowColor: '#60a0ff',
    shadowOffset: {width: 3, height: 3},
    shadowOpacity: 0.75,
    shadowRadius: 4,
  },
  label: {fontSize: 12, letterSpacing: 2, color: '#ffffff'},
});

const lightStyles = StyleSheet.create({
  root: {flex: 1, padding: 12, gap: 8, backgroundColor: '#eeeeec'},
  button: {
    width: 120,
    height: 36,
    borderRadius: 18,
    alignItems: 'flex-start',
    justifyContent: 'center',
    backgroundColor: '#f0c060',
    shadowColor: '#000000',
    shadowOffset: {width: 6, height: 3},
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  label: {fontSize: 16, letterSpacing: 0, color: '#101112'},
});
