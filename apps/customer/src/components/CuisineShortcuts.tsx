import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import type { Cuisine } from '../data/types';
import { useDirection } from '../lib/direction';
import { useT } from '../i18n';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

const choices = [
  { key: 'all', icon: 'store' },
  { key: 'seafood', image: require('../../assets/coastal/seafood.png') },
  { key: 'egyptian', image: require('../../assets/coastal/egyptian.png') },
  { key: 'breakfast', image: require('../../assets/coastal/breakfast.png') },
  { key: 'burgers', image: require('../../assets/coastal/burgers.png') },
  { key: 'street_food', icon: 'restaurant' }, { key: 'sweets', icon: 'restaurant' },
  { key: 'italian', icon: 'restaurant' },
] as const;

export function CuisineShortcuts({value,onSelect}: {value:Cuisine|'all';onSelect:(key:Cuisine|'all')=>void}) {
  const dir = useDirection();
  const t = useT();
  const styles = useStyles();
  const colors = useThemeColors();
  return <View style={{ marginTop: 18 }}>
    <Text accessibilityRole="header" style={[styles.title,dir.text]}>{t('coast.craving')}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.list, dir.row]}>
      {choices.map((choice) => <Pressable key={choice.key} accessibilityRole="button"
        accessibilityState={{selected:value===choice.key}} onPress={()=>onSelect(choice.key)} style={styles.tile}>
        <View style={[styles.photo, value===choice.key && styles.selected]}>
          {'image' in choice ? <Image accessible={false} source={choice.image} resizeMode="contain" style={styles.image}/> :
            <Icon name={choice.key==='all'?'search':'dish'} size={23} color={colors.ink2}/>}
        </View>
        <Text style={styles.label}>{t('cuisine.'+choice.key)}</Text>
      </Pressable>)}
    </ScrollView>
  </View>;
}

const useStyles=makeStyles(colors=>({
  title:{marginHorizontal:18,fontSize:22,fontWeight:'700',color:colors.ink},
  list:{gap:8,paddingHorizontal:16,paddingVertical:8},
  tile:{width:80,alignItems:'center',gap:4},
  photo:{width:'100%',height:60,borderRadius:12,backgroundColor:colors.bgSoft,alignItems:'center',justifyContent:'center',borderWidth:2,borderColor:'transparent'},
  selected:{borderColor:colors.sea},image:{width:'93%',height:'95%'},
  label:{color:colors.ink,fontSize:12,fontWeight:'600',textAlign:'center'},
}));
