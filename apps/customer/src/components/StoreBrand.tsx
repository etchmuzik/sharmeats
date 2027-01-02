import { memo } from 'react';
import { SvgXml } from 'react-native-svg';
import { storeMarks, type StoreMark } from './storeMarks';

export const StoreBrand = memo(function StoreBrand({ store, size }: { store: StoreMark; size: number }) {
  return <SvgXml accessible={false} xml={storeMarks[store]} width={size} height={size} />;
});
