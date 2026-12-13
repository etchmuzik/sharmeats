import { IconLabel } from '../src/components/IconLabel';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../src/components/BackButton';
import { RestaurantCard } from '../src/components/RestaurantCard';
import { Icon } from '../src/components/Icon';
import { db } from '../src/data';
import type { MenuItem, Restaurant } from '../src/data/types';
import { useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { useChristmas } from '../src/lib/useChristmas';
import { useCoastalType } from '../src/lib/useCoastalType';
import { formatEgp } from '../src/lib/format';
import { seafoodTerms } from '../src/lib/mealBudget';
import { openRestaurants } from '../src/lib/openHours';
import { useSession } from '../src/store/session';
import { makeStyles, ThemedStatusBar, useThemeColors } from '../src/themeProvider';

type Meal = { dish:MenuItem; kitchen:Restaurant };
type Collection = { status:'loading'|'error' } | {status:'loaded'; meals: Meal[]; kitchens: Restaurant[] };

export default function BeachCollection() {
  const t = useT();
  const dir = useDirection();
  const locale = useSession(s=>s.locale);
  const router = useRouter();
  const styles = useStyles();
  const colors = useThemeColors();
  const face = useCoastalType();
  const christmas = useChristmas();
  const insets = useSafeAreaInsets();
  const [attempt,setAttempt] = useState(0);
  const [collection,setCollection] = useState<Collection>({status:'loading'});
  useEffect(()=>{
    let current=true;
    setCollection({status:'loading'});
    (async()=>{
      const [kitchens, lists] = await Promise.all([
        db.restaurants.list(), Promise.all(seafoodTerms.map(term=>db.menus.search(term,12))),
      ]);
      const visible = new Map(openRestaurants(kitchens).map(kitchen => [kitchen.id, kitchen]));
      const dishes = new Map(lists.flat().map(dish=>[dish.id,dish]));
      const meals = [...dishes.values()].flatMap(dish=>{
        const kitchen=visible.get(dish.restaurantId);
        return kitchen && dish.isAvailable ? [{dish,kitchen}] : [];
      }).sort((a,b)=>a.dish.priceEgp-b.dish.priceEgp || a.dish.name.localeCompare(b.dish.name));
      // Keep the kitchen list for days when no seafood is in stock.
      const ordered = [...visible.values(), ...kitchens.filter(k => !visible.has(k.id))];
      if(current) setCollection({status:'loaded', meals, kitchens: ordered});
    })().catch(()=>{ if(current) setCollection({status:'error'}); });
    return ()=>{current=false;};
  },[attempt]);
  return <ScrollView style={styles.screen} contentContainerStyle={{paddingTop:insets.top+8,paddingBottom:insets.bottom+24}}>
    <ThemedStatusBar />
    <View style={[styles.top,dir.row]}><BackButton /></View>
    <Image accessible={false} source={christmas ? require('../assets/coastal/christmas-by-the-sea.webp') : require('../assets/coastal/beach.webp')}
      style={[styles.cover, christmas && dir.isRtl && { transform: [{ scaleX: -1 }] }]}/>
    <View style={styles.body}>
      <Text accessibilityRole="header" style={[styles.title,dir.text,{fontFamily:face.regular}]}>{t(christmas ? 'christmas.title' : 'coast.collectionTitle')}</Text>
      {collection.status==='loading' && <ActivityIndicator color={colors.sea} accessibilityLabel={t('common.loading')}/>}
      {collection.status==='error' && <View><Text style={[styles.meta,dir.text]}>{t('common.error')}</Text>
        <Pressable accessibilityRole="button" style={styles.button} onPress={()=>setAttempt(a=>a+1)}><IconLabel icon="refresh" style={styles.buttonText}>{t('common.retry')}</IconLabel></Pressable></View>}
      {collection.status==='loaded' && (collection.meals.length ? collection.meals.map(({dish,kitchen})=>
        <Pressable key={dish.id} style={[styles.row,dir.row]} accessibilityRole="button"
          accessibilityLabel={[dish.name,kitchen.name,formatEgp(dish.priceEgp,locale)].join(', ')}
          onPress={()=>router.push({pathname:'/item/[id]',params:{id:dish.id}})}>
          {dish.image ? <Image source={{uri:dish.image}} style={styles.thumb}/> : <View style={[styles.thumb,styles.placeholder]}><Icon name="seafood" size={24} color={colors.ink2}/></View>}
          <View style={{flex:1}}><Text style={[styles.name,dir.text]}>{dish.name}</Text><Text style={[styles.meta,dir.text]}>{kitchen.name}</Text></View>
          <Text style={styles.price}>{formatEgp(dish.priceEgp,locale)}</Text>
        </Pressable>) : christmas && collection.kitchens.length ? (
          <View style={{ gap: 12 }}>
            {collection.kitchens.slice(0, 6).map(restaurant =>
              <RestaurantCard key={restaurant.id} restaurant={restaurant} />)}
            {collection.kitchens.length > 6 && (
              <Pressable accessibilityRole="button" style={[styles.button, {alignSelf: dir.alignStart}]}
                onPress={() => router.push('/(tabs)/browse')}>
                <IconLabel icon="search" style={styles.buttonText}>{t('cart.browse')}</IconLabel>
              </Pressable>
            )}
          </View>
        ) : <View><Text style={[styles.meta,dir.text]}>{t(christmas ? 'christmas.empty' : 'coast.collectionEmpty')}</Text>
          <Pressable accessibilityRole="button" style={styles.button} onPress={()=>router.push('/(tabs)/browse')}><IconLabel icon="search" style={styles.buttonText}>{t('tabs.browse')}</IconLabel></Pressable></View>)}
    </View>
  </ScrollView>;
}
const useStyles=makeStyles(c=>({
  screen:{flex:1},top:{paddingHorizontal:16,paddingBottom:8},
  cover:{height:200,width:'100%',backgroundColor:c.bgSoft},body:{padding:18,gap:14},
  title:{fontSize:39,lineHeight:44,color:c.ink},
  row:{alignItems:'center',gap:12,borderBottomWidth:1,borderColor:c.line,paddingVertical:10,minHeight:68},
  thumb:{width:56,height:54,borderRadius:10,backgroundColor:c.bgSoft},placeholder:{alignItems:'center',justifyContent:'center'},
  name:{color:c.ink,fontSize:16,fontWeight:'600'},meta:{color:c.ink2,fontSize:14,marginTop:2},
  price:{fontSize:14,color:c.ink,fontWeight:'700'},button:{alignSelf:'flex-start',marginTop:12,padding:12,borderRadius:10,backgroundColor:c.accent},
  buttonText:{color:c.onAccent,fontWeight:'700'},
}));
