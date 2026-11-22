"""Portable JSON Schema representation for token-constrained generation.
Converts mixed null/string enums without changing the allowed data values.
"""
from copy import deepcopy
from caption_contract import schema as runtime_schema

def schema(context):
 def portable(node):
  if isinstance(node,list):return [portable(v) for v in node]
  if not isinstance(node,dict):return node
  out={k:portable(v) for k,v in node.items()}
  if 'enum' in out:
   values=out['enum']
   if None in values and len(values)>1:
    rest=[v for v in values if v is not None]
    return {'anyOf':[{'type':'null'},{'type':'string','enum':rest}]}
   if all(isinstance(x,str) for x in values):out['type']='string'
  return out
 return portable(deepcopy(runtime_schema(context)))
