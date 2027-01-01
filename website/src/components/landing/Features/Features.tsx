import type {ReactNode} from 'react';
import clsx from 'clsx';
import Heading from '@theme/Heading';

import Section from '../Section/Section';
import card from '../card.module.css';
import {icons, type IconName} from './icons';

import styles from './Features.module.css';

const features: {icon: IconName; title: string; body: string}[] = [
  {
    icon: 'atom',
    title: 'The React you already know',
    body: 'JSX, hooks, the Animated API and flexbox styles, exactly as you would write them for iOS or Android.',
  },
  {
    icon: 'chip',
    title: 'A pure C99 engine',
    body: 'Scene graph, Yoga-compatible flexbox layout, anti-aliased shapes, shadows, transforms and gradients, drawn straight into a framebuffer or SPI display.',
  },
  {
    icon: 'split',
    title: 'One app, two flows',
    body: 'Compile your JSX ahead of time to a package for a microcontroller, or run full React on QuickJS on a Linux-class device. It is a build flag, not a rewrite.',
  },
  {
    icon: 'feather',
    title: 'No heap, and checked before it runs',
    body: 'The ahead-of-time flow leaves no JavaScript engine and no heap on the device. A package is verified whole at load, and every fault has a defined outcome.',
  },
  {
    icon: 'bolt',
    title: 'Hot reload, no hardware',
    body: 'The engine also compiles to WebAssembly. Develop in the browser with a device frame, then flash the same app.',
  },
  {
    icon: 'touch',
    title: 'Native animation and touch',
    body: 'Animations, multitouch hit-testing, scroll momentum and dial widgets run inside the engine, not in JavaScript.',
  },
];

export default function Features(): ReactNode {
  return (
    <Section
      eyebrow="Why Embedded React"
      title="Not React talking to a microcontroller. React on the microcontroller.">
      <div className={styles.grid}>
        {features.map(feature => (
          <article
            key={feature.title}
            className={clsx(card.card, card.interactive, styles.feature)}>
            <svg viewBox="0 0 24 24" className={styles.icon} aria-hidden="true">
              {icons[feature.icon]}
            </svg>
            <Heading as="h3">{feature.title}</Heading>
            <p>{feature.body}</p>
          </article>
        ))}
      </div>
    </Section>
  );
}
