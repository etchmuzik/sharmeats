import { memo } from 'react';
import { Image } from 'react-native';
import { storeMarks, type StoreMark } from './storeMarks';

export const StoreBrand = memo(function StoreBrand({ store, size }: { store: StoreMark; size: number }) {
  return (
    <Image accessible={false} source={storeMarks[store]} fadeDuration={0} resizeMode="contain"
      style={{ width: size, height: size }} />
  );
});
