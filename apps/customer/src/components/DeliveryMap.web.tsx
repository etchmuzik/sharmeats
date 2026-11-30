import { Children, cloneElement, isValidElement, forwardRef, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Draggable, Map, Overlay, ZoomControl, type PigeonProps } from 'pigeon-maps';

type Point = [number, number];
type Coordinate = { latitude: number; longitude: number };
export type Region = Coordinate & { latitudeDelta: number; longitudeDelta: number };
type CoordinateEvent = { nativeEvent: { coordinate: Coordinate } };
type MapHandle = {
  animateToRegion: (region: Region) => void;
  fitToCoordinates: (coordinates: Coordinate[], options: { edgePadding: Padding }) => void;
};
type Padding = { top: number; right: number; bottom: number; left: number };

const pointOf = ({ latitude, longitude }: Coordinate): Point => [latitude, longitude];
const eventAt = ([latitude, longitude]: Point): CoordinateEvent => ({ nativeEvent: { coordinate: { latitude, longitude } } });

/** Latitude as a fraction of the complete Web Mercator world, measured from north. */
function mercatorY(latitude: number) {
  const radians = Math.max(-85.0511, Math.min(85.0511, latitude)) * Math.PI / 180;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
}

interface MapProps {
  initialRegion: Region;
  children?: ReactNode;
  onPress?: (event: CoordinateEvent) => void;
  onPanDrag?: () => void;
}

/** Address selection and live order tracking share the same interactive web map. */
const DeliveryMap = forwardRef<MapHandle, MapProps>(function DeliveryMap({ initialRegion, children, onPress, onPanDrag }, ref) {
  const container = useRef<HTMLDivElement>(null);
  const [center, setCenter] = useState<Point>(() => pointOf(initialRegion));
  const [zoom, setZoom] = useState(14);

  useImperativeHandle(ref, () => ({
    animateToRegion(region) {
      setCenter(pointOf(region));
      setZoom(14);
    },
    fitToCoordinates(coordinates, { edgePadding }) {
      const box = container.current?.getBoundingClientRect();
      if (!coordinates.length || !box?.width || !box.height) return;
      const latitudes = coordinates.map(point => point.latitude);
      const longitudes = coordinates.map(point => point.longitude);
      const north = Math.max(...latitudes), south = Math.min(...latitudes);
      const west = Math.min(...longitudes), east = Math.max(...longitudes);
      const width = Math.max(1, box.width - edgePadding.left - edgePadding.right);
      const height = Math.max(1, box.height - edgePadding.top - edgePadding.bottom);
      const scaleX = width / (256 * Math.max((east - west) / 360, 0.000001));
      const scaleY = height / (256 * Math.max(mercatorY(south) - mercatorY(north), 0.000001));
      setCenter([(north + south) / 2, (east + west) / 2]);
      setZoom(Math.max(1, Math.min(17, Math.floor(Math.log2(Math.min(scaleX, scaleY))))));
    },
  }), []);

  return (
    <div ref={container} style={{ position: 'absolute', inset: 0, direction: 'ltr' }}
      onPointerMoveCapture={event => { if (event.buttons === 1) onPanDrag?.(); }}>
      <Map center={center} zoom={zoom}
        onBoundsChanged={bounds => { setCenter(bounds.center); setZoom(bounds.zoom); }}
        onClick={({ latLng }) => onPress?.(eventAt(latLng))}>
        {Children.map(children, child => {
          if (!isValidElement<MarkerProps>(child) || child.type !== Marker) return child;
          return cloneElement(child, {
            anchor: pointOf(child.props.coordinate),
            offset: child.props.draggable ? [10, 10] : [17, 17],
          });
        })}
        <ZoomControl />
      </Map>
    </div>
  );
});

interface MarkerProps extends PigeonProps {
  coordinate: Coordinate;
  children?: ReactNode;
  draggable?: boolean;
  onDragEnd?: (event: CoordinateEvent) => void;
  pinColor?: string;
}

export function Marker({ coordinate, children, draggable, onDragEnd, pinColor, ...overlay }: MarkerProps) {
  const anchor = pointOf(coordinate);
  if (draggable) {
    return (
      <Draggable {...overlay} anchor={anchor} offset={[10, 10]} onDragEnd={point => onDragEnd?.(eventAt(point))}>
        <span style={{ display: 'block', width: 20, height: 20, borderRadius: '50%', background: pinColor,
          border: '2px solid white', boxSizing: 'border-box', boxShadow: '0 1px 4px #555', cursor: 'grab' }} />
      </Draggable>
    );
  }
  return <Overlay {...overlay} anchor={anchor} offset={[17, 17]}>{children}</Overlay>;
}

export default DeliveryMap;
