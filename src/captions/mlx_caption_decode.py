"""Syntax-only LM Format Enforcer adapter for MLX inference.
Tokenizer normalization follows LMFE's official Transformers integration.
No caption wording, spatial answer, or reference plan enters the constraint.
"""
from lmformatenforcer import JsonSchemaParser,TokenEnforcer,TokenEnforcerTokenizerData
import mlx.core as mx

def tokenizer_data(tokenizer):
 tokenizer=getattr(tokenizer,'_tokenizer',tokenizer)
 zero=tokenizer.encode('0')[-1];special=set(tokenizer.all_special_ids);regular=[]
 for i in range(len(tokenizer)):
  if i in special:continue
  after=tokenizer.decode([zero,i])[1:];alone=tokenizer.decode([i]);regular.append((i,after,len(after)>len(alone)))
 return TokenEnforcerTokenizerData(regular,lambda ids:tokenizer.decode(ids).rstrip('�'),tokenizer.eos_token_id,False,len(tokenizer))

def constraint(data,schema):
 enforcer=TokenEnforcer(data,JsonSchemaParser(schema));initial=None
 def processor(tokens,logits):
  nonlocal initial
  ids=tokens.tolist()
  if initial is None:initial=len(ids)
  # MLX supplies the final prompt token on the first step; LMFE needs only completion tokens.
  allowed=enforcer.get_allowed_tokens(ids[initial:]).allowed_tokens
  mask=mx.full(logits.shape,-float('inf'));mask[:,mx.array(allowed)]=0
  return logits+mask
 return processor
