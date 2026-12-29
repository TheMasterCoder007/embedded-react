import type {ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import Heading from '@theme/Heading';

import Section from '../Section/Section';
import card from '../card.module.css';

import styles from './Flows.module.css';

// Flow B first: it is the one a microcontroller project starts with.
const flows = [
  {
    tag: 'Flow B · ahead of time',
    title: 'For every microcontroller',
    steps: [
      'JSX',
      'AOT compiler',
      'Verified package',
      'Flow B runtime on the chip',
      'C engine',
    ],
    body: 'State, handlers and animations are compiled into a package that a small fixed runtime checks and runs. No JavaScript engine and no heap, an instruction budget for every event, and a defined outcome for every fault. Internal RAM is enough. Not certified to any safety standard.',
  },
  {
    tag: 'Flow A · runtime',
    title: 'Full React for Linux-class devices',
    steps: [
      'JSX',
      'esbuild bundle',
      'QuickJS bytecode',
      'React reconciler on the device',
      'C engine',
    ],
    body: 'A real React reconciler on QuickJS: anything JavaScript can express, and hot reload that keeps state. Meant for a board such as a Raspberry Pi, with RAM to spare for the JavaScript heap.',
  },
];

export default function Flows(): ReactNode {
  return (
    <Section
      eyebrow="Two ways to ship"
      title="Compiled ahead of time for microcontrollers. Full React for Linux-class devices."
      tinted>
      <div className={styles.flows}>
        {flows.map(flow => (
          <article key={flow.tag} className={clsx(card.card, styles.flow)}>
            <p className={styles.tag}>{flow.tag}</p>
            <Heading as="h3">{flow.title}</Heading>
            <ol className={styles.steps}>
              {flow.steps.map(step => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className={styles.body}>{flow.body}</p>
          </article>
        ))}
      </div>
      <p className={styles.more}>
        <Link to="/concepts/two-flows">Which flow to pick →</Link>
      </p>
    </Section>
  );
}
