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

import {type ReactNode, useRef, useState} from 'react';
import {type Int, scrollTo, ScrollView, StyleSheet, View} from 'embedded-react';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

const NAV_HEIGHT = 72;
const PAGE_WIDTH = screen.width;
const PAGE_HEIGHT = screen.height - NAV_HEIGHT;

/*----------------------------------------------------------------------------------------------------------------------
 - Component: Pager
 ---------------------------------------------------------------------------------------------------------------------*/

interface PagerProps {
  children: ReactNode;
}

/**
 * @brief Pager component.
 *
 * @param children - Pager children.
 * @returns Pager component.
 */
export function Pager({children}: PagerProps) {
  const pager = useRef(null);
  const [page, setPage] = useState<Int>(0);

  const goTo = (index: Int): void => {
    scrollTo(pager.current, {x: index * PAGE_WIDTH, animated: true});
  };

  return (
    <View style={styles.root}>
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        style={styles.pages}
        onMomentumScrollEnd={event =>
          setPage(Math.round(event.scrollX / PAGE_WIDTH))
        }>
        {children}
      </ScrollView>
      {/*<NavBar page={page} onSelect={goTo} />*/}
    </View>
  );
}

/*----------------------------------------------------------------------------------------------------------------------
 - Style Sheets
 ---------------------------------------------------------------------------------------------------------------------*/
const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  pages: {
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
  },
});
