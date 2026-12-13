import { CheckoutAddressKinds } from '../../src/components/CheckoutAddressKinds';
import { addressKind } from '../../src/lib/checkoutDetails';
import { useDirection } from '../../src/lib/direction';
import { IconLabel } from '../../src/components/IconLabel';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { Icon } from '../../src/components/Icon';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { MapPinPicker, type LatLng } from '../../src/components/MapPinPicker';
import { font, radius } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { useT } from '../../src/i18n';
import { db } from '../../src/data';
import type { Address, AddressKind, Hotel } from '../../src/data/types';
import { useSession } from '../../src/store/session';
import { selection, success } from '../../src/haptics';
import { radioAccessibilityState } from '../../src/lib/accessibility';
import { useGoBack } from '../../src/lib/navigation';

export default function AddAddress() {
  const colors = useThemeColors();
  const styles = useStyles();
  const goBack = useGoBack('/address/picker');
  const insets = useSafeAreaInsets();
  const t = useT();
  const { kind: kindParam } = useLocalSearchParams<{ kind?: string }>();
  const dir = useDirection();
  const [kind, setKind] = useState<AddressKind>(() => addressKind(kindParam));
  const setSelectedAddressId = useSession((s) => s.setSelectedAddressId);

  const [hotelQuery, setHotelQuery] = useState('');
  const [hotelState, setHotelState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [hotelRevision, setHotelRevision] = useState(0);
  const [manualHotel, setManualHotel] = useState(false);
  const [hotels, setHotels] = useState<Hotel[]>([]);
  const [pickedHotel, setPickedHotel] = useState<Hotel | null>(null);
  const [room, setRoom] = useState('');
  const [handoff, setHandoff] = useState<'lobby' | 'reception' | 'poolside'>('lobby');

  const [street, setStreet] = useState('');
  const [block, setBlock] = useState('');
  const [floor, setFloor] = useState('');
  const [apt, setApt] = useState('');
  const [landmark, setLandmark] = useState('');

  const [beachName, setBeachName] = useState('');
  const [coords, setCoords] = useState<LatLng | null>(null);
  // While a finger is on the map, the page must not scroll — otherwise map
  // panning / pin dragging scrolls the form instead.
  const [mapActive, setMapActive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const pinLabels = {
    hint: t('address.pinHint'),
    pinned: coords
      ? `${t('address.pinned')} (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`
      : t('address.pinned'),
    locateMe: t('address.locateMe'),
    locating: t('address.locating'),
    denied: t(Platform.OS === 'web' ? 'address.browserLocationDenied' : 'address.locationDenied'),
    failed: t('address.locationFailed'),
  };

  useEffect(() => {
    if (kind !== 'hotel' || pickedHotel || manualHotel) return;
    let active = true;
    setHotelState('loading');
    const timer = setTimeout(() => {
      db.hotels.search(hotelQuery.trim()).then(rows => {
        if (!active) return;
        setHotels(hotelQuery.trim() ? rows : rows.slice(0, 5));
        setHotelState('ready');
      }).catch(() => {
        if (active) setHotelState('failed');
      });
    }, hotelQuery ? 220 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [hotelQuery, kind, hotelRevision, pickedHotel, manualHotel]);

  // A manually entered hotel has no directory location. Require a map pin.
  const hotelName = manualHotel ? hotelQuery.trim() : pickedHotel?.name;
  const pinRequired = kind === 'beach_pin' || (kind === 'hotel' && manualHotel);
  const canSave =
    kind === 'hotel'
      ? !!hotelName && room.trim().length > 0 && (!manualHotel || !!coords)
      : kind === 'street'
        ? street.trim().length > 0
        : beachName.trim().length > 0 && !!coords;

  const save = async () => {
    if (saving || !canSave) return; // guard against double-tap → duplicate insert
    const geo = coords ? { lat: coords.lat, lng: coords.lng } : {};
    let a: Address;
    if (kind === 'hotel' && hotelName) {
      a = {
        id: `a-${Date.now()}`,
        kind: 'hotel',
        label: hotelName,
        hotelId: pickedHotel?.id,
        hotelName,
        roomNumber: room.trim(),
        handoff,
        ...geo,
      };
    } else if (kind === 'street') {
      const blockTrim = block.trim();
      const floorTrim = floor.trim();
      const aptTrim = apt.trim();
      a = {
        id: `a-${Date.now()}`,
        kind: 'street',
        label: t('address.street'),
        streetText: street.trim(),
        building: blockTrim ? `${t('address.block')} ${blockTrim}` : undefined,
        apartment:
          floorTrim || aptTrim
            ? [
                floorTrim ? `${t('address.floor')} ${floorTrim}` : '',
                aptTrim ? `${t('address.apt')} ${aptTrim}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined,
        landmark: landmark.trim() || undefined,
        ...geo,
      };
    } else {
      a = {
        id: `a-${Date.now()}`,
        kind: 'beach_pin',
        label: t('address.beachPin'),
        beachName: beachName.trim(),
        ...geo,
      };
    }

    setSaving(true);
    setSaveError(null);
    try {
      // Persist and use the SERVER-returned id (the DB assigns a real UUID;
      // the local `a-${Date.now()}` id is not the row's id). Selecting the
      // returned id ensures checkout points at the address that was just saved.
      const saved = await db.user.addAddress(a);
      setSelectedAddressId(saved.id);
      success();
      goBack();
    } catch {
      setSaveError(t('address.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.head, dir.row, { paddingTop: insets.top + 12 }]}>
        <BackButton fallback="/address/picker" />
        <Text style={styles.title}>{t('address.add')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <ScrollView
        scrollEnabled={!mapActive}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 20, paddingBottom: 140 + insets.bottom, gap: 16 }}>
        <CheckoutAddressKinds active={kind} disabled={saving} onChange={next => {
          if (next === kind) return;
          setKind(next);
          setMapActive(false);
          setCoords(null);
          setSaveError(null);
        }} />
        {kind === 'hotel' && (
          <>
            <Text style={[styles.label, dir.text]}>{t(manualHotel ? 'address.enterHotel' : 'address.searchHotel')}</Text>
            <TextInput
              testID="address-add-hotel-search"
              value={hotelQuery}
              onChangeText={value => {
                setHotelQuery(value);
                if (pickedHotel) setCoords(null);
                setPickedHotel(null);
                setHotelState('loading');
              }}
              placeholder={t('address.hotelSearchPlaceholder')}
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t(manualHotel ? 'address.enterHotel' : 'address.searchHotel')}
              style={[styles.input, dir.text]}
            />
            <View style={{ gap: 8 }}>
              {!manualHotel && !pickedHotel && hotelState === 'loading' && <Text style={[styles.hotelMeta, dir.text]}>{t('common.loading')}</Text>}
              {!manualHotel && !pickedHotel && hotelState === 'failed' && (
                <View accessibilityRole="alert">
                  <Text style={[styles.hotelMeta, dir.text]}>{t('common.error')}</Text>
                  <PrimaryButton variant="secondary" icon="refresh" label={t('common.retry')} onPress={() => setHotelRevision(n => n + 1)} />
                </View>
              )}
              {!manualHotel && !pickedHotel && hotelState === 'ready' && !hotels.length && (
                <Text style={[styles.hotelMeta, dir.text]}>{t('address.noHotels')}</Text>
              )}
              {(pickedHotel ? [pickedHotel] : manualHotel || hotelState !== 'ready' ? [] : hotels).map((h) => (
                <Pressable
                  key={h.id}
                  testID={`address-add-hotel-${h.id}`}
                  onPress={() => {
                    selection();
                    setPickedHotel(h);
                    setHotelQuery(h.name);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={radioAccessibilityState(pickedHotel?.id === h.id)}
                  accessibilityLabel={[h.name, h.brand, t('zone.' + h.zone)].filter(Boolean).join(', ')}
                  style={[
                    styles.hotelRow, dir.row,
                    pickedHotel?.id === h.id && { borderColor: colors.accent, backgroundColor: colors.accentSoft },
                  ]}>
                  <Icon name="hotel" size={20} color={colors.sea} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.hotelName, dir.text]}>{h.name}</Text>
                    <Text style={[styles.hotelMeta, dir.text]}>
                      {[h.brand, t('zone.' + h.zone)].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  {h.verified && (
                    <View style={styles.verifiedTag}>
                      <IconLabel icon="verified" size={14} style={styles.verifiedText}>{t('address.verified')}</IconLabel>
                    </View>
                  )}
                </Pressable>
              ))}
              {!pickedHotel && (
                <Pressable accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}
                  onPress={() => { setManualHotel(!manualHotel); setHotelState('loading'); setCoords(null); }}>
                  <IconLabel icon={manualHotel ? 'search' : 'location'} style={[styles.pinNudge, dir.text]}>
                    {t(manualHotel ? 'address.searchHotel' : 'address.manualHotel')}
                  </IconLabel>
                </Pressable>
              )}
            </View>

            <Text style={[styles.label, dir.text]}>{t('address.roomNumber')}</Text>
            <TextInput
              testID="address-add-room-number"
              value={room}
              onChangeText={setRoom}
              placeholder="412"
              placeholderTextColor={colors.ink3}
              autoCapitalize="characters"
              accessibilityLabel={t('address.roomNumber')}
              style={[styles.input, dir.text]}
            />

            <Text style={[styles.label, dir.text]}>{t('address.handoff')}</Text>
            <View style={[styles.segment, dir.row]}>
              {(['lobby', 'reception', 'poolside'] as const).map((h) => (
                <Pressable
                  key={h}
                  onPress={() => {
                    selection();
                    setHandoff(h);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={radioAccessibilityState(handoff === h)}
                  accessibilityLabel={h === 'lobby' ? t('address.lobby') : h === 'reception' ? t('address.reception') : t('address.poolside')}
                  style={[styles.segBtn, handoff === h && styles.segBtnActive]}>
                  <IconLabel icon={h === 'poolside' ? 'pool' : h === 'reception' ? 'handoff' : 'hotel'} style={[styles.segText, handoff === h && { color: colors.onInk }]}>
                    {h === 'lobby' ? t('address.lobby') : h === 'reception' ? t('address.reception') : t('address.poolside')}
                  </IconLabel>
                </Pressable>
              ))}
            </View>
          </>
        )}

        {kind === 'street' && (
          <>
            <Text style={[styles.label, dir.text]}>{t('address.streetText')}</Text>
            <TextInput value={street} onChangeText={setStreet} style={[styles.input, dir.text]} placeholder={t('address.streetPlaceholder')} placeholderTextColor={colors.ink3} accessibilityLabel={t('address.streetText')} />
            <View style={[dir.row, { gap: 10 }]}>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[styles.label, dir.text]}>{t('address.block')}</Text>
                <TextInput value={block} onChangeText={setBlock} style={[styles.input, dir.text]} placeholder="14" placeholderTextColor={colors.ink3} keyboardType="number-pad" accessibilityLabel={t('address.block')} />
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[styles.label, dir.text]}>{t('address.floor')}</Text>
                <TextInput value={floor} onChangeText={setFloor} style={[styles.input, dir.text]} placeholder="3" placeholderTextColor={colors.ink3} keyboardType="number-pad" accessibilityLabel={t('address.floor')} />
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[styles.label, dir.text]}>{t('address.apt')}</Text>
                <TextInput value={apt} onChangeText={setApt} style={[styles.input, dir.text]} placeholder="7" placeholderTextColor={colors.ink3} accessibilityLabel={t('address.apt')} />
              </View>
            </View>
            <Text style={[styles.label, dir.text]}>{t('address.landmark')}</Text>
            <TextInput value={landmark} onChangeText={setLandmark} style={[styles.input, dir.text]} placeholder={t('address.landmarkPlaceholder')} placeholderTextColor={colors.ink3} accessibilityLabel={t('address.landmark')} />
          </>
        )}

        {kind === 'beach_pin' && (
          <>
            <Text style={[styles.label, dir.text]}>{t('address.beachName')}</Text>
            <TextInput
              value={beachName}
              onChangeText={setBeachName}
              style={[styles.input, dir.text]}
              placeholder={t('address.beachNamePlaceholder')}
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t('address.beachName')}
            />
          </>
        )}

        <Text style={[styles.label, dir.text]}>{t('address.pinTitle')}</Text>
        {!coords && (
          <Text style={[styles.pinNudge, dir.text]}>{t(pinRequired ? 'address.pinRequired' : 'address.pinRecommended')}</Text>
        )}
        <MapPinPicker
          key={kind + (manualHotel ? '-manual' : '')}
          value={coords}
          onChange={setCoords}
          onInteractionChange={setMapActive}
          labels={pinLabels}
        />
      </ScrollView>

      <View style={[styles.bottom, { paddingBottom: 24 + insets.bottom }]}>
        {saveError && <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.saveError}>{saveError}</Text>}
        <PrimaryButton
          icon="check"
          testID="address-add-save"
          label={saving ? t('address.saving') : t('address.saveAndUse')}
          onPress={save}
          loading={saving}
          disabled={!canSave || saving}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => ({
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { flexShrink: 1, textAlign: 'center', fontSize: font.sizes['5xl'], fontWeight: font.weights.extrabold, letterSpacing: -0.4, color: colors.ink },
  label: { fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.ink2, textTransform: 'uppercase', letterSpacing: 0.5 },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: font.sizes.xl,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  hotelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderWidth: 1.5,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  hotelName: { fontSize: font.sizes.xl, color: colors.ink, fontWeight: font.weights.bold },
  hotelMeta: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 2 },
  verifiedTag: { backgroundColor: colors.seaSoft, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  verifiedText: { color: colors.sea, fontSize: font.sizes.xs, fontWeight: font.weights.bold },
  segment: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  segBtn: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.pill, backgroundColor: colors.bgSoft },
  segBtnActive: { backgroundColor: colors.ink },
  segText: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  pinNudge: { fontSize: font.sizes.base, color: colors.ink2, marginTop: -6 },
  saveError: { fontSize: font.sizes.base, color: colors.accentText, fontWeight: font.weights.medium, marginBottom: 10, textAlign: 'center' },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
}));
