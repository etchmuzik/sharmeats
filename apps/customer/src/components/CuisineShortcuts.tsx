import { Pressable, ScrollView, Text, View } from 'react-native';
import type { Cuisine } from '../data/types';
import { useDirection } from '../lib/direction';
import { useT } from '../i18n';
import { makeStyles } from '../themeProvider';
import { CuisineArtwork, type CuisineChoice } from './CuisineArtwork';

const choices: CuisineChoice[] = ['all', 'seafood', 'egyptian', 'breakfast', 'burgers', 'street_food', 'sweets', 'italian'];

export function CuisineShortcuts({value,onSelect}: {value:Cuisine|'all';onSelect:(key:Cuisine|'all')=>void}) {
  const dir = useDirection();
  const t = useT();
  const styles = useStyles();
  return <View style={{ marginTop: 18 }}>
    <Text accessibilityRole="header" style={[styles.title,dir.text]}>{t('coast.craving')}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.list, dir.row]}>
      {choices.map((choice) => <Pressable key={choice} accessibilityRole="button"
        accessibilityLabel={t('cuisine.'+choice)} accessibilityState={{selected:value===choice}} onPress={()=>onSelect(choice)} style={styles.tile}>
        <View style={[styles.photo, value===choice && styles.selected]}>
          <CuisineArtwork cuisine={choice} size={48} />
        </View>
        <Text style={styles.label}>{t('cuisine.'+choice)}</Text>
      </Pressable>)}
    </ScrollView>
  </View>;
}

const useStyles=makeStyles(colors=>({
  title:{marginHorizontal:18,fontSize:22,fontWeight:'700',color:colors.ink},
  list:{gap:8,paddingHorizontal:16,paddingVertical:8},
  tile:{width:80,alignItems:'center',gap:4},
  photo:{width:'100%',height:60,borderRadius:12,backgroundColor:colors.bgSoft,alignItems:'center',justifyContent:'center',borderWidth:2,borderColor:'transparent'},
  selected:{borderColor:colors.sea},
  label:{color:colors.ink,fontSize:12,fontWeight:'600',textAlign:'center'},
}));
