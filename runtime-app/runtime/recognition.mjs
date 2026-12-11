// Only screenshot facts and identity candidates enter the model. Supplier costs stay private.
const pick=(value,keys)=>Object.fromEntries(keys.filter(k=>value?.[k]!=null).map(k=>[k,value[k]]));
export function publicOriginalRecognition(r){
  if(r?.provider==='liangpiao_original'&&r.cinema){
    return {...pick(r,['provider','recognize_id','match_level','no_match_reason','price_mismatch','cinema','movie','show','seats','candidates','ocr']),final_results:pick(r.final_results,['cityCode','cityName','cinemaId','cinemaName','movieId','movieName','showId','hallName','startTime','dimension','language','maxSeatsPerOrder'])};
  }
  return {provider:'liangpiao_original',recognize_id:r.recognize_id,match_level:r.match_level,no_match_reason:r.no_match_reason,price_mismatch:r.price_mismatch===true,
    cinema:{id:r.cinema_id,name:r.cinema_name,city:r.city_name,source_city_id:r.final_results?.cityCode},
    movie:{id:r.movie_id,name:r.movie_name},show:{id:r.show_id,hall:r.hall_name,start_time:r.start_time,reference:r.reference},
    seats:(r.seats||[]).map(s=>pick(s,['seatName','seatNo','rowNo','colNo','rowLabel','colLabel','areaId','status','graphRow','graphCol'])),
    candidates:r.candidates,ocr:pick(r.raw_results,['isSeatSelection','platform','city','cinema','cinemaTruncated','hall','film','dimension','language','showtime','seat','confidence']),
    final_results:pick(r.final_results,['cityCode','cityName','cinemaId','cinemaName','movieId','movieName','showId','hallName','startTime','dimension','language','maxSeatsPerOrder']),
  };
}
