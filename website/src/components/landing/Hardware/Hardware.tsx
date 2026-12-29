import type {ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';

import Section from '../Section/Section';
import card from '../card.module.css';

import styles from './Hardware.module.css';

const boards = [
  {
    name: 'ESP32-S3',
    note: '800×480 RGB panel · Flow B or A',
    to: '/guides/boards/esp32-s3',
  },
  {
    name: 'ESP32-P4',
    note: '1024×600 MIPI-DSI panel · Flow B',
    to: '/guides/boards/esp32-p4',
  },
  {
    name: 'ESP32 “CYD”',
    note: 'No PSRAM · SPI display · Flow B',
    to: '/guides/boards/esp32-cyd',
  },
  {
    name: 'RP2040',
    note: '240×280 SPI display · Flow B',
    to: '/guides/boards/rp2040',
  },
  {
    name: 'STM32H7',
    note: 'Chrom-ART backend · Flow B',
    to: '/guides/boards/stm32h7',
  },
  {
    name: 'Desktop',
    note: 'Linux, macOS, Windows · SDL',
    to: '/guides/boards/linux',
  },
];

export default function Hardware(): ReactNode {
  return (
    <Section
      eyebrow="Hardware"
      title="From a 7-inch RGB panel down to a watch-sized SPI display.">
      <div className={styles.boards}>
        {boards.map(board => (
          <Link
            key={board.name}
            to={board.to}
            className={clsx(card.card, card.interactive, styles.board)}>
            <strong>{board.name}</strong>
            <span>{board.note}</span>
          </Link>
        ))}
      </div>
    </Section>
  );
}
